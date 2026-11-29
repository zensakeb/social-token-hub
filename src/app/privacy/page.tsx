import Link from "next/link";

export default function PrivacyPage() {
  const supportEmail =
    process.env.SMTP_USER?.trim() || "support@socialtokenhub.app";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200/80 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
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
              href="/terms"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            >
              Terms &amp; Risk
            </Link>
            <Link
              href="/"
              className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-4 py-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
          <span className="inline-flex items-center rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
            Privacy &amp; Data Protection
          </span>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Privacy Policy
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            This Privacy Policy explains what information Social Token Hub
            collects, how we protect it, and the strict boundaries we keep with
            your Google account, social handles, and bKash details.
          </p>
        </div>

        {/* Highlighted Summary Box */}
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-6 shadow-xs sm:p-8">
          <h2 className="text-base font-bold text-emerald-950">
            At a Glance — Our Privacy Promise
          </h2>
          <ul className="mt-3 space-y-2 text-sm text-emerald-900">
            <li className="flex items-start gap-2.5">
              <span className="mt-0.5 font-bold text-emerald-700">✓</span>
              <span>
                We <strong>never</strong> ask for your Google, social media, or
                bKash passwords or PINs.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <span className="mt-0.5 font-bold text-emerald-700">✓</span>
              <span>
                We <strong>never</strong> read your Gmail inbox, messages, or
                Google Contacts.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <span className="mt-0.5 font-bold text-emerald-700">✓</span>
              <span>
                We <strong>never</strong> sell, rent, or broker your personal
                data to third parties.
              </span>
            </li>
          </ul>
        </section>

        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              1. Information We Collect
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
              <li>
                <strong>Google OAuth Identity:</strong> Your verified Gmail
                address, Google subject identifier, name, and profile picture
                URL (`openid email profile` scope only).
              </li>
              <li>
                <strong>Creator Profile &amp; Public Social Handles:</strong>{" "}
                Your chosen display name and the public handles you submit
                (Instagram, Facebook, X, YouTube, or TikTok) plus task proof
                URLs.
              </li>
              <li>
                <strong>Mobile &amp; bKash Settlement Details:</strong> Your
                Bangladeshi mobile number, bKash wallet number, transaction IDs
                (TrxID), and token/BDT settlement amounts.
              </li>
              <li>
                <strong>Security &amp; Audit Records:</strong> Client IP address
                and user-agent at terms acceptance, immutable token ledger
                entries, and rate-limit metadata.
              </li>
            </ul>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              2. What We Never Collect
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
              <li>
                No Google account passwords, social media passwords, or private
                OAuth tokens for posting on your behalf.
              </li>
              <li>No bKash account PINs, OTPs from bKash, or card numbers.</li>
              <li>
                No access to your Gmail inbox, sent mail, Google Drive files, or
                contact lists.
              </li>
            </ul>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              3. How We Use Your Information
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
              <li>
                <strong>Authentication &amp; Fraud Prevention:</strong>{" "}
                Signing you in securely via Google OAuth and enforcing one-claim
                per campaign and anti-abuse rate limits.
              </li>
              <li>
                <strong>Gmail OTP Transaction Authorization:</strong> Sending
                6-digit verification codes to your verified Gmail address before
                creating bKash deposit or withdrawal requests.
              </li>
              <li>
                <strong>Task Verification &amp; bKash Payouts:</strong>{" "}
                Matching task completions to campaign requirements and settling
                approved BDT payouts to your bKash number.
              </li>
            </ul>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              4. Data Storage &amp; Security
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-600">
              <li>
                <strong>Encrypted Transport &amp; Database:</strong> Application
                data is stored in SSL/TLS-encrypted PostgreSQL with row-locked
                balance transactions.
              </li>
              <li>
                <strong>HttpOnly Session Cookies:</strong> Sessions are signed
                with HS256 JWTs inside `HttpOnly`, `SameSite=Lax` cookies so
                client scripts cannot read session credentials.
              </li>
              <li>
                <strong>Hashed Short-Lived OTPs:</strong> Email OTP codes are
                stored exclusively as SHA-256 hashes, expire after 5 minutes,
                and allow a maximum of 3 verification attempts.
              </li>
              <li>
                <strong>Encrypted Backups:</strong> Automated database backups
                are symmetrically encrypted with AES-256 before storage.
              </li>
            </ul>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              5. Information Sharing
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              We share zero personal data with advertisers or data brokers. Only
              the public social handle and proof URL you submit for a specific
              task claim are exposed for campaign audit and fraud review. Your
              email, phone number, and bKash number are never sold or shared
              with third-party marketers.
            </p>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              6. Your Rights &amp; Account Deletion
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              You can update your display name, avatar URL, bKash number, and
              social handles at any time from the Profile Settings dialog in
              your dashboard. To request a full data export or account deletion
              (subject to retaining immutable financial ledger audit records as
              required for anti-fraud compliance), email{" "}
              <a
                href={`mailto:${supportEmail}`}
                className="font-semibold text-indigo-600 underline hover:text-indigo-500"
              >
                {supportEmail}
              </a>{" "}
              from your registered Gmail address.
            </p>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-500">
          <span>Social Token Hub · Privacy &amp; Security</span>
          <div className="flex items-center gap-4">
            <Link href="/terms" className="font-medium hover:text-slate-900">
              Terms &amp; Risk Disclosure
            </Link>
            <Link
              href="/"
              className="font-semibold text-indigo-600 hover:text-indigo-500"
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
