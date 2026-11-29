import Link from "next/link";
import { RISK_DISCLOSURE } from "@/lib/compliance/risk-disclosure";

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200/80 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-xs font-bold text-white shadow-xs">
              ST
            </div>
            <span className="text-sm font-semibold text-slate-900">
              Social Token Hub
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <Link
              href="/privacy"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            >
              Privacy Policy
            </Link>
            <Link
              href="/"
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            >
              Back to Hub
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
              Version {RISK_DISCLOSURE.version}
            </span>
            <span className="text-xs font-medium text-slate-500">
              Effective {RISK_DISCLOSURE.effectiveDate}
            </span>
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            {RISK_DISCLOSURE.title}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {RISK_DISCLOSURE.subtitle}
          </p>
        </div>

        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6 shadow-xs sm:p-8">
          <h2 className="text-base font-bold text-emerald-950 sm:text-lg">
            Fee &amp; Payout Schedule
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-4 text-xs sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-200/80 bg-white p-4">
              <p className="font-semibold uppercase tracking-wider text-slate-500">
                Campaign Fee
              </p>
              <p className="mt-1 text-base font-bold text-slate-900">
                10% of Reward Pool
              </p>
              <p className="mt-1 text-slate-600">
                Capped at 1,000 tokens max per post.
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200/80 bg-white p-4">
              <p className="font-semibold uppercase tracking-wider text-slate-500">
                Minimum Withdrawal
              </p>
              <p className="mt-1 text-base font-bold text-slate-900">
                2,000 Tokens
              </p>
              <p className="mt-1 text-slate-600">
                Required minimum per bKash payout request.
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200/80 bg-white p-4">
              <p className="font-semibold uppercase tracking-wider text-slate-500">
                Withdrawal Fee
              </p>
              <p className="mt-1 text-base font-bold text-slate-900">
                50 Tokens Flat
              </p>
              <p className="mt-1 text-slate-600">
                Net payout = (Tokens Requested - 50) converted to BDT.
              </p>
            </div>
          </div>
        </section>

        <div className="space-y-4">
          {RISK_DISCLOSURE.sections.map((section) => (
            <section
              key={section.id}
              className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs sm:p-8"
            >
              <h2 className="text-base font-bold text-slate-900 sm:text-lg">
                {section.title}
              </h2>
              <p className="mt-2 text-sm font-medium text-emerald-700">
                {section.summary}
              </p>
              <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
                {section.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-6 text-sm text-amber-950 shadow-xs sm:p-8">
          <p className="font-bold text-amber-950">
            Required Consent Statements at Activation
          </p>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-amber-900">
            <li>{RISK_DISCLOSURE.checkboxes.acceptTermsLabel}</li>
            <li>{RISK_DISCLOSURE.checkboxes.acknowledgeRiskLabel}</li>
          </ul>
          <p className="mt-4 text-xs text-amber-800">
            Acceptance is recorded immutably with your user ID, terms version (
            <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono">
              {RISK_DISCLOSURE.version}
            </code>
            ), timestamp, and IP address.
          </p>
        </div>
      </main>
    </div>
  );
}
