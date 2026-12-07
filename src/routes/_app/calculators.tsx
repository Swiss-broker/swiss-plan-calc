import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";

import { zodValidator, fallback } from "@tanstack/zod-adapter";
import { z } from "zod";
import {
  Calculator,
  Coins,
  PiggyBank,
  Landmark,
  Map,
  TrendingUp,
  HeartHandshake,
  HeartPulse,
  Wallet,
  Layers,
  Info,
  Users,
  UserPlus,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/contexts/LanguageContext";
import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import { GuideSlotProvider, GuideSlotTarget } from "@/components/calculators/GuideMode";

const layoutSearchSchema = z.object({
  clientId: fallback(z.string().uuid().optional(), undefined),
  // Dossier actif : doit survivre au changement de calculateur via ce menu
  // du haut, sinon toute simulation enregistrée ensuite perd son dossier et
  // atterrit dans "Historique" au lieu du dossier réellement actif.
  caseId: fallback(z.string().uuid().optional(), undefined),
});

export const Route = createFileRoute("/_app/calculators")({
  head: () => ({ meta: [{ title: "Calculateurs · SwissBroker Pro" }] }),
  validateSearch: zodValidator(layoutSearchSchema),
  component: CalculatorsLayout,
});

// Ordre aligné sur ClientCalculatorBar.tsx (CHIPS) : Budget, Fiscal global
// (pour que son taux marginal soit déjà disponible quand on arrive sur le
// 3e pilier), 1er pilier, 2e pilier, 3e pilier, Prestations consolidées,
// puis le reste — même ordre des deux côtés (barre du dossier et menu du
// haut) et même ordre que le PDF de synthèse (cahier des charges point 7,
// révisé), au lieu de listes codées séparément qui avaient divergé.
const TABS = [
  { to: "/calculators", labelKey: "calc.tab.overview", icon: Calculator, exact: true as boolean },
  {
    to: "/calculators/budget",
    labelKey: "calc.budget.title",
    icon: Wallet,
    exact: false as boolean,
  },
  {
    to: "/calculators/tax-global",
    labelKey: "calc.global.title",
    icon: Coins,
    exact: false as boolean,
  },
  {
    to: "/calculators/avs-ai",
    labelKey: "calc.tab.avs",
    icon: HeartHandshake,
    exact: false as boolean,
  },
  { to: "/calculators/lpp", labelKey: "calc.tab.lpp", icon: Landmark, exact: false as boolean },
  {
    to: "/calculators/pillar3a",
    labelKey: "calc.tab.pillar3a",
    icon: PiggyBank,
    exact: false as boolean,
  },
  {
    to: "/calculators/consolidated-benefits",
    labelKey: "calc.consolidated.title",
    icon: Layers,
    exact: false as boolean,
  },
  {
    to: "/calculators/vested-benefits",
    labelKey: "calc.tab.vested_benefits",
    icon: Landmark,
    exact: false as boolean,
  },
  {
    to: "/calculators/health-insurance-france",
    labelKey: "calc.tab.health_fr",
    icon: Coins,
    exact: false as boolean,
  },
  {
    to: "/calculators/canton-compare",
    labelKey: "calc.tab.canton_compare",
    icon: Map,
    exact: false as boolean,
  },
  {
    to: "/calculators/retirement",
    labelKey: "calc.tab.retirement",
    icon: TrendingUp,
    exact: false as boolean,
  },
] as const;

const MORE_TABS = [
  {
    to: "/calculators/health-insurance-resident",
    labelKey: "calc.tab.health_resident",
    icon: HeartPulse,
    exact: false as boolean,
  },
  {
    to: "/calculators/overtime",
    labelKey: "calc.tab.overtime",
    icon: Coins,
    exact: false as boolean,
  },
  {
    to: "/calculators/director-compensation",
    labelKey: "calc.tab.director",
    icon: TrendingUp,
    exact: false as boolean,
  },
  {
    to: "/calculators/investment-compare",
    labelKey: "calc.tab.investment_compare",
    icon: TrendingUp,
    exact: false as boolean,
  },
] as const;

const ALL_TABS = [...TABS, ...MORE_TABS] as const;

// Article wiki "comment utiliser ce calculateur" associé à chaque route,
// affiché en tête de page via WikiHelpLink.
const CALC_WIKI_SLUGS: Record<string, string> = {
  "/calculators": "calc-vue-ensemble",
  "/calculators/budget": "calc-budget",
  "/calculators/tax-global": "calc-fiscal-global",
  "/calculators/avs-ai": "calc-avs-ai",
  "/calculators/lpp": "calc-lpp",
  "/calculators/pillar3a": "calc-pillar3a",
  "/calculators/vested-benefits": "calc-vested-benefits",
  "/calculators/consolidated-benefits": "calc-consolidated-benefits",
  "/calculators/health-insurance-france": "calc-health-france",
  "/calculators/canton-compare": "calc-canton-compare",
  "/calculators/retirement": "calc-retirement",
  "/calculators/health-insurance-resident": "calc-health-resident",
  "/calculators/overtime": "calc-overtime",
  "/calculators/director-compensation": "calc-director-compensation",
  "/calculators/investment-compare": "calc-investment-compare",
};

function CalculatorsLayout() {
  const t = useT();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const { clientId, caseId } = Route.useSearch();
  const tabSearch = clientId ? { clientId, ...(caseId ? { caseId } : {}) } : undefined;
  const currentTab =
    [...ALL_TABS]
      .reverse()
      .find((tab) => (tab.exact ? pathname === tab.to : pathname.startsWith(tab.to)))?.to ??
    "/calculators";
  const isMoreActive = MORE_TABS.some((tab) => pathname.startsWith(tab.to));
  const inClientContext = Boolean(clientId);
  return (
    <GuideSlotProvider>
    <div
      className={cn(
        "min-h-[calc(100vh-3.5rem)] transition-colors",
        inClientContext && "bg-primary/10 border-l-4 border-primary",
      )}
    >
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-6">
          {inClientContext && (
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/40 bg-primary/15 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-primary">
              <span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
              {t("calc.client_mode")}
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-3xl font-bold tracking-tight">{t("nav.calculators")}</h1>
              <p className="mt-1 text-sm text-muted-foreground">{t("calc.subtitle")}</p>
            </div>
            {CALC_WIKI_SLUGS[currentTab] && <WikiHelpLink article={CALC_WIKI_SLUGS[currentTab]} />}
          </div>
        </div>

        {/* Hors dossier client : rien de ce qui est saisi ici n'est rangé chez
            un client, il faut le dire clairement. */}
        {!inClientContext && (
          <div className="mb-6 flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100">
            <div className="flex min-w-0 items-start gap-3">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold">{t("calc.free_mode.title")}</p>
                <p className="mt-0.5 text-amber-900/90 dark:text-amber-100/80">{t("calc.free_mode.body")}</p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Link
                to="/clients"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white/70 px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-white dark:border-amber-600 dark:bg-transparent dark:text-amber-100 dark:hover:bg-amber-900/40"
              >
                <Users className="h-3.5 w-3.5" />
                {t("calc.free_mode.open_client")}
              </Link>
              <Link
                to="/clients/new"
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {t("calc.free_mode.new_client")}
              </Link>
            </div>
          </div>
        )}

          {/* Emplacement unique du bouton "Mode guide" de chaque calculateur,
            entre le titre et la barre d'onglets (cahier des charges point 12) —
            voir GuideSlot/GuideSlotTarget dans GuideMode.tsx. */}
          <GuideSlotTarget className="mb-4 flex justify-end" />

        {/* Mobile: select fallback for quick switching */}
        <div className="mb-4 sm:hidden">
          <Select
            value={currentTab}
            onValueChange={(v) =>
              navigate({ to: v as (typeof ALL_TABS)[number]["to"], search: tabSearch })
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ALL_TABS.map((tab) => (
                <SelectItem key={tab.to} value={tab.to}>
                  {t(tab.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Tablet+: wrapping tab bar (jamais d'élément caché hors champ) */}
        <div className="mb-6 hidden sm:block">
          <nav className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-card/50 p-1">
            {TABS.map((tab) => {
              const active = tab.exact ? pathname === tab.to : pathname.startsWith(tab.to);
              return (
                <Link
                  key={tab.to}
                  to={tab.to}
                  search={tabSearch}
                  className={cn(
                    "flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                    active
                      ? "bg-primary text-primary-foreground shadow-elegant"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <tab.icon className="h-4 w-4" />
                  {t(tab.labelKey)}
                </Link>
              );
            })}
            <Select
              value={isMoreActive ? currentTab : ""}
              onValueChange={(v) =>
                navigate({ to: v as (typeof MORE_TABS)[number]["to"], search: tabSearch })
              }
            >
              <SelectTrigger
                className={cn(
                  "h-auto w-auto gap-1.5 whitespace-nowrap rounded-lg border-0 px-3 py-2 text-sm font-medium",
                  isMoreActive
                    ? "bg-primary text-primary-foreground shadow-elegant"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <span>{t("calc.tab.more")}</span>
              </SelectTrigger>
              <SelectContent>
                {MORE_TABS.map((tab) => (
                  <SelectItem key={tab.to} value={tab.to}>
                    <span className="flex items-center gap-2">
                      <tab.icon className="h-4 w-4" />
                      {t(tab.labelKey)}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </nav>
        </div>
        <Outlet />
      </div>
    </div>
    </GuideSlotProvider>
  );
}
