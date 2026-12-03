-- Zone A "Vertrek werf": ship a module from block A with only a zaaknummer.
-- Reuses ship side-effects (clear location, RENTED, SHIPPED slot, dossier recompute)
-- without requiring the full plan → F → place pipeline.

-- Allow FORKLIFT_DRIVER / PRODUCTION to update rental status fields only.
-- Required so ship / return / yard-departure SECURITY DEFINER RPCs can set
-- modules.status + rented_to_project for roles that already have moveModules.
create or replace function public.enforce_module_update_permissions()
returns trigger
language plpgsql
as $$
declare
  v_role public.app_role;
begin
  v_role := public.current_app_role();

  if v_role is null or v_role = 'ADMIN' then
    return new;
  end if;

  if v_role = 'OFFICE' then
    if new.module_number is distinct from old.module_number
      or new.module_type_id is distinct from old.module_type_id then
      raise exception 'OFFICE cannot change module number or type';
    end if;
    return new;
  end if;

  if v_role in ('FORKLIFT_DRIVER', 'PRODUCTION') then
    if new.module_number is distinct from old.module_number
      or new.module_type_id is distinct from old.module_type_id then
      raise exception 'Role % cannot change module number or type', v_role;
    end if;
    if new.notes is distinct from old.notes then
      raise exception 'Role % cannot change module notes', v_role;
    end if;
    return new;
  end if;

  raise exception 'Role % cannot update modules', v_role;
end;
$$;

create or replace function public.ship_yard_departure(
  p_module_id uuid,
  p_dossier_number text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_number text := btrim(coalesce(p_dossier_number, ''));
  v_placeholder text := 'n.v.t.';
  v_module_number text;
  v_module_status public.module_status;
  v_from_slot uuid;
  v_block text;
  v_dossier public.dispatch_dossiers%rowtype;
  v_slot public.dispatch_slots%rowtype;
  v_active public.dispatch_slots%rowtype;
  v_dossier_status public.dispatch_dossier_status;
  v_seq integer;
  v_slot_count integer;
  v_shipped integer;
  v_note text;
  v_rented_label text;
  v_created_dossier boolean := false;
begin
  if v_user is null then
    return jsonb_build_object('ok', false, 'error_code', 'UNAUTHENTICATED');
  end if;
  if not public.has_role(array['ADMIN', 'FORKLIFT_DRIVER', 'OFFICE', 'PRODUCTION']::public.app_role[]) then
    return jsonb_build_object('ok', false, 'error_code', 'FORBIDDEN');
  end if;

  if char_length(v_number) = 0 then
    return jsonb_build_object('ok', false, 'error_code', 'DISPATCH_INCOMPLETE');
  end if;

  perform pg_advisory_xact_lock(('x' || substr(md5('yard-departure:' || p_module_id::text), 1, 16))::bit(64)::bigint);

  select m.module_number, m.status
    into v_module_number, v_module_status
  from public.modules m
  where m.id = p_module_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'NOT_FOUND');
  end if;

  -- Idempotent: already shipped / on rent with active SHIPPED assignment.
  select ds.*
    into v_active
  from public.dispatch_slots ds
  where ds.module_id = p_module_id
    and ds.status = 'SHIPPED'
  order by ds.shipped_at desc nulls last
  limit 1
  for update;

  if found then
    select d.* into v_dossier from public.dispatch_dossiers d where d.id = v_active.dossier_id for update;
    select count(*) into v_shipped
    from public.dispatch_slots
    where dossier_id = v_active.dossier_id and status in ('SHIPPED', 'RETURNED');
    return jsonb_build_object(
      'ok', true,
      'unchanged', true,
      'dossier_id', v_active.dossier_id,
      'dossier_number', v_dossier.dossier_number,
      'shipped_count', v_shipped,
      'total_modules', v_dossier.total_modules,
      'status', v_dossier.status
    );
  end if;

  select ml.slot_id, b.code
    into v_from_slot, v_block
  from public.module_locations ml
  join public.yard_slots s on s.id = ml.slot_id
  join public.yard_blocks b on b.id = s.block_id
  where ml.module_id = p_module_id
  for update of ml;

  if v_from_slot is null or v_block is distinct from 'A' then
    return jsonb_build_object('ok', false, 'error_code', 'DISPATCH_NOT_IN_A');
  end if;

  -- Block if already actively assigned to another unfinished dossier.
  select ds.*
    into v_active
  from public.dispatch_slots ds
  where ds.module_id = p_module_id
    and ds.status in ('ASSIGNED', 'PLACED')
  order by case ds.status when 'PLACED' then 0 else 1 end
  limit 1
  for update;

  if found then
    select d.* into v_dossier from public.dispatch_dossiers d where d.id = v_active.dossier_id for update;
    if lower(v_dossier.dossier_number) is distinct from lower(v_number) then
      return jsonb_build_object('ok', false, 'error_code', 'MODULE_IN_DOSSIER');
    end if;
    v_slot := v_active;
  else
    select d.*
      into v_dossier
    from public.dispatch_dossiers d
    where lower(d.dossier_number) = lower(v_number)
    for update;

    if not found then
      insert into public.dispatch_dossiers (
        dossier_number,
        customer_name,
        site_location,
        total_modules,
        status,
        created_by
      ) values (
        v_number,
        v_placeholder,
        v_placeholder,
        1,
        'ACTIVE',
        v_user
      )
      returning * into v_dossier;
      v_created_dossier := true;
    else
      if v_dossier.status in ('DRAFT', 'CANCELLED') then
        update public.dispatch_dossiers
        set status = 'ACTIVE'
        where id = v_dossier.id
        returning * into v_dossier;
      end if;
    end if;

    select coalesce(max(sequence_number), 0) + 1
      into v_seq
    from public.dispatch_slots
    where dossier_id = v_dossier.id;

    insert into public.dispatch_slots (
      dossier_id,
      reserved_position_id,
      sequence_number,
      level,
      module_id,
      status,
      assigned_at,
      assigned_by,
      placed_at
    ) values (
      v_dossier.id,
      null,
      v_seq,
      'GROUND',
      p_module_id,
      'PLACED',
      now(),
      v_user,
      now()
    )
    returning * into v_slot;

    select count(*) into v_slot_count
    from public.dispatch_slots
    where dossier_id = v_dossier.id;

    if v_slot_count > v_dossier.total_modules then
      update public.dispatch_dossiers
      set total_modules = v_slot_count
      where id = v_dossier.id
      returning * into v_dossier;
    end if;
  end if;

  if v_dossier.customer_name = v_placeholder and v_dossier.site_location = v_placeholder then
    v_rented_label := left(format('Zaak %s', v_dossier.dossier_number), 200);
  else
    v_rented_label := left(format('%s – %s', v_dossier.customer_name, v_dossier.site_location), 200);
  end if;

  v_note := format(
    'Module %s vertrek werf (zone A) voor zaak %s.',
    v_module_number,
    v_dossier.dossier_number
  );
  perform set_config('app.movement_notes', v_note, true);

  delete from public.module_locations where module_id = p_module_id;

  update public.modules
  set
    status = 'RENTED',
    rented_to_project = v_rented_label
  where id = p_module_id;

  update public.dispatch_slots
  set
    status = 'SHIPPED',
    shipped_at = coalesce(shipped_at, now()),
    shipped_by = coalesce(shipped_by, v_user)
  where id = v_slot.id;

  if v_slot.reserved_position_id is not null then
    perform public.dispatch_release_reserved_position_if_idle(v_slot.reserved_position_id);
  end if;

  v_dossier_status := public.dispatch_recompute_dossier_status(v_dossier.id);

  select count(*) into v_shipped
  from public.dispatch_slots
  where dossier_id = v_dossier.id and status in ('SHIPPED', 'RETURNED');

  return jsonb_build_object(
    'ok', true,
    'dossier_id', v_dossier.id,
    'dossier_number', v_dossier.dossier_number,
    'shipped_count', v_shipped,
    'total_modules', greatest(v_dossier.total_modules, v_shipped),
    'status', v_dossier_status,
    'created_dossier', v_created_dossier
  );
end;
$$;

grant execute on function public.ship_yard_departure(uuid, text) to authenticated;

comment on function public.ship_yard_departure(uuid, text) is
  'Ship a module currently in yard block A to a zaak/dossier by number; clears yard location and marks RENTED/SHIPPED.';
