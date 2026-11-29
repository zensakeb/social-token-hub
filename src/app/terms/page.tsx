import Link from "next/link";
import { RISK_DISCLOSURE } from "@/lib/compliance/risk-disclosure";

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-6">
          <div>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-500/30">
                Version {RISK_DISCLOSURE.version}
              </span>
              <span className="text-xs text-slate-400">
                Effective {RISK_DISCLOSURE.effectiveDate}
              </span>
            </div>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-white">
              {RISK_DISCLOSURE.title}
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              {RISK_DISCLOSURE.subtitle}
            </p>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800"
          >
            Back to Hub
          </Link>
        </div>

        <div className="space-y-5">
          {RISK_DISCLOSURE.sections.map((section) => (
            <section
              key={section.id}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-6"
            >
              <h2 className="text-lg font-semibold text-white">
                {section.title}
              </h2>
              <p className="mt-2 text-sm font-medium text-emerald-300/90">
                {section.summary}
              </p>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-300">
                {section.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200">
          <p className="font-semibold text-amber-100">
            Required Consent Statements at Registration
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-200/90">
            <li>{RISK_DISCLOSURE.checkboxes.acceptTermsLabel}</li>
            <li>{RISK_DISCLOSURE.checkboxes.acknowledgeRiskLabel}</li>
          </ul>
          <p className="mt-3 text-xs text-amber-300/80">
            Acceptance is recorded immutably with your user ID, terms version (
            <code>{RISK_DISCLOSURE.version}</code>), timestamp, and IP address.
          </p>
        </div>
      </div>
    </div>
  );
}
