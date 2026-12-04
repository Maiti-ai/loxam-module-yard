"use client";

import {useState, useTransition} from "react";
import {useTranslations} from "next-intl";
import {Link, useRouter} from "@/i18n/navigation";
import {TouchButton} from "@/components/ui/touch-button";
import {shipYardDepartureAction} from "@/features/dispatch/actions";
import type {DispatchAssignment} from "@/features/dispatch/types";
import {normalizeZaaknummer} from "@/features/dispatch/yard-departure";
import {formatGroundPositionLabel, formatLevelLabel} from "@/lib/format";
import type {ModuleSummary} from "@/features/yard-locations/types";

export function YardDeparture({
  module,
  assignment = null,
}: {
  module: ModuleSummary;
  assignment?: DispatchAssignment | null;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [zaaknummer, setZaaknummer] = useState(assignment?.dossierNumber ?? "");
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    dossierNumber: string;
    dossierId: string;
  } | null>(null);

  const locationLabel = module.location
    ? `${formatGroundPositionLabel({
        blockCode: module.location.blockCode,
        rowCode: module.location.rowCode,
        positionCode: module.location.positionCode,
      })} · ${formatLevelLabel(module.location.level)}`
    : null;

  function goConfirm() {
    setError(null);
    const normalized = normalizeZaaknummer(zaaknummer);
    if (!normalized) {
      setError(t("errors.DISPATCH_INCOMPLETE"));
      return;
    }
    setZaaknummer(normalized);
    setStep("confirm");
  }

  function confirmDeparture() {
    if (pending) {
      return;
    }
    const normalized = normalizeZaaknummer(zaaknummer);
    if (!normalized) {
      setError(t("errors.DISPATCH_INCOMPLETE"));
      setStep("form");
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await shipYardDepartureAction(module.id, normalized);
      if (!result.ok) {
        setError(t(`errors.${result.code}`));
        setStep("form");
        return;
      }
      setDone({dossierNumber: result.dossierNumber, dossierId: result.dossierId});
      setStep("done");
      router.refresh();
    });
  }

  if (step === "done" && done) {
    return (
      <div className="space-y-6">
        <p className="text-xs font-bold tracking-[0.22em] text-loxam-free uppercase">OK</p>
        <h1 className="text-4xl font-black uppercase">
          {t("module.label")} {module.moduleNumber} {t("dispatch.yardDepartureOk")}
        </h1>
        <p className="text-3xl font-black">{t("dispatch.lifecycle.shipped")}</p>
        <p className="text-2xl font-black">
          {t("dispatch.dossier")} {done.dossierNumber}
        </p>
        <TouchButton onClick={() => router.push(`/zaken/${done.dossierId}`)}>
          {t("dispatch.openDossier")}
        </TouchButton>
        <TouchButton variant="secondary" onClick={() => router.push(`/modules/${module.moduleNumber}`)}>
          {t("common.open")}
        </TouchButton>
      </div>
    );
  }

  if (step === "confirm") {
    return (
      <div className="space-y-6">
        <h1 className="text-3xl font-black">
          {t("dispatch.yardDepartureConfirm", {
            module: module.moduleNumber,
            dossier: zaaknummer,
          })}
        </h1>
        {error ? (
          <p className="border-4 border-loxam-occupied bg-loxam-occupied-soft p-4 font-bold">{error}</p>
        ) : null}
        <TouchButton disabled={pending} onClick={confirmDeparture}>
          {pending ? t("dispatch.yardDeparting") : t("dispatch.confirmYardDeparture")}
        </TouchButton>
        <TouchButton variant="secondary" disabled={pending} onClick={() => setStep("form")}>
          {t("common.cancel")}
        </TouchButton>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-xs font-bold tracking-[0.22em] text-loxam-red uppercase">
        {t("dispatch.yardDeparture")}
      </p>
      <h1 className="text-4xl font-black">
        {t("module.label")} {module.moduleNumber}
      </h1>
      {locationLabel ? (
        <div className="border-4 border-loxam-black bg-white p-5">
          <p className="text-sm font-bold uppercase text-loxam-muted">{t("module.location")}</p>
          <p className="mt-2 text-2xl font-black">{locationLabel}</p>
        </div>
      ) : null}
      <label className="block space-y-2">
        <span className="text-sm font-black uppercase tracking-[0.16em] text-loxam-muted">
          {t("dispatch.dossierNumber")}
        </span>
        <input
          value={zaaknummer}
          onChange={(event) => setZaaknummer(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("dispatch.dossierNumberPlaceholder")}
          className="min-h-16 w-full border-4 border-loxam-black bg-white px-4 text-2xl font-black outline-none focus:border-loxam-red"
        />
      </label>
      {error ? (
        <p className="border-4 border-loxam-occupied bg-loxam-occupied-soft p-4 font-bold">{error}</p>
      ) : null}
      <TouchButton disabled={pending} onClick={goConfirm}>
        {t("dispatch.confirmYardDeparture")}
      </TouchButton>
      <Link
        href={`/modules/${module.moduleNumber}`}
        className="block text-center text-sm font-black uppercase text-loxam-muted"
      >
        {t("common.cancel")}
      </Link>
    </div>
  );
}
