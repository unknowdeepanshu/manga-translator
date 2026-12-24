import type { Metadata } from "next";
import { LegalPage, LegalSection, type TocItem } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How Koma handles account, payment, credit, and temporary image-processing data for its manhwa translation service.",
};

// Placeholders — replace with verified details before launch (see README).
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "[support email to be added]";
const OPERATOR = "[legal operator name, registration details and address to be added]";
const JURISDICTION = "[operating jurisdiction to be added]";

const TOC: TocItem[] = [
  { id: "p-operator", label: "Service Operator" },
  { id: "p-data", label: "Data We Collect" },
  { id: "p-images", label: "Comic Image Processing and Storage" },
  { id: "p-use", label: "How We Use Data" },
  { id: "p-lawful-bases", label: "Legal Bases" },
  { id: "p-sharing", label: "Sharing and Third-Party Providers" },
  { id: "p-no-sale", label: "Data We Do Not Sell" },
  { id: "p-transfers", label: "International Data Transfers" },
  { id: "p-retention", label: "Data Retention" },
  { id: "p-security", label: "Security" },
  { id: "p-cookies", label: "Cookies and Local Storage" },
  { id: "p-rights", label: "Your Privacy Rights" },
  { id: "p-children", label: "Children" },
  { id: "p-updates", label: "Policy Updates" },
  { id: "p-contact", label: "Contact" },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro="Koma is a manhwa translation service. This policy explains — in plain terms and based on how the service is actually built — what data we collect, what our providers process, how long things are kept, and the choices you have. The short version: we store account, subscription, and credit records needed to run your plan, and comic images never live in our website database."
      lastUpdated="December 23, 2026"
      current="privacy"
      toc={TOC}
    >
      <LegalSection id="p-operator" title="1. Service Operator">
        <p>
          Koma is operated by {OPERATOR}, operating under the laws of {JURISDICTION}. In this
          policy, “Koma”, “we” and “us” refer to that operator. Privacy questions can be sent to{" "}
          <strong>{SUPPORT_EMAIL}</strong>.
        </p>
      </LegalSection>

      <LegalSection id="p-data" title="2. Data We Collect">
        <p>We only collect information necessary to operate Koma. Categories:</p>
        <p>
          <strong>Account information.</strong> When you sign in with Google we receive your
          Google account identifier, email address, display name, and profile picture URL (if
          your Google account provides one). Supabase Authentication manages your session;
          session cookies identify you to the website. Google sign-in is the only sign-in
          method — we never receive or store your Google password.
        </p>
        <p>
          <strong>Payment and credit information.</strong> Your current plan, available
          translation-credit balance, subscription status and billing-period dates, the Dodo
          Payments customer and subscription identifiers for your subscription, payment
          references for granted credits, and a ledger of credit transactions (grants,
          consumption, reversals) used for accounting and reconciliation. We do not store card
          numbers or other payment-card details; Dodo Payments handles those.
        </p>
        <p>
          <strong>Technical and operational information.</strong> Necessary server logs (for
          example, request method and path, response status, processing duration, request and
          job identifiers, and error codes), API requests made by the extension and website,
          translation processing status, error information, and security/abuse-prevention data
          needed to keep the service reliable and to investigate misuse. Our backend logs do
          not include comic image contents.
        </p>
      </LegalSection>

      <LegalSection id="p-images" title="3. Comic Image Processing and Storage">
        <p>
          To translate a manhwa page, Koma detects text in the image, recognizes it (OCR),
          may mask and remove the original text where applicable, translates the recognized
          text, and returns the result to your browser extension. The following is how images
          are handled, and it is important:
        </p>
        <ul>
          <li>
            <strong>We do not permanently store uploaded comic images in Supabase.</strong>{" "}
            Comic images are not saved to our website database or to Supabase Storage.
          </li>
          <li>
            <strong>We do not maintain a permanent comic image database or a translated-image
              gallery.</strong> The website has no image gallery, and images are not retained as
            your translation history.
          </li>
          <li>
            <strong>Images are temporarily processed by the FastAPI translation backend.</strong>{" "}
            During processing, working files (the uploaded image, masking/inpainting results
            and related processing artifacts) exist on the processing server so the pipeline
            can complete and deliver your result. They are not presented to you as a stored
            history on this website.
          </li>
          <li>
            <strong>Temporary files are subject to deletion under the configured retention
              policy</strong> for the deployment processing your request, and are not to be kept
            once they are no longer needed. We do not promise immediate deletion the instant a
            translation finishes: a temporary processing file may remain on the processing
            server for the remainder of its retention window, and until a deployment’s
            automatic cleanup is verified, a temporary file may remain on that server after
            processing completes. No fixed retention period is stated in this policy; do not
            rely on a specific number of hours or days.
          </li>
          <li>
            <strong>Third-party AI/translation providers may process image or text data</strong>{" "}
            where a provider is configured to do so (see section 6). What leaves our backend
            depends on the configured provider: translated text extraction is sent to the
            configured provider to produce the translation.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="p-use" title="4. How We Use Data">
        <p>We use the data described above to:</p>
        <ul>
          <li>Authenticate you through Google and maintain your account.</li>
          <li>Manage your subscription and billing status with Dodo Payments.</li>
          <li>Grant, track and deduct translation credits, and reconcile payments.</li>
          <li>Process the translations you request in the extension.</li>
          <li>Prevent abuse, fraud, unauthorized access and credit circumvention.</li>
          <li>Monitor service performance, diagnose errors and improve reliability.</li>
          <li>Provide customer support and respond to your requests.</li>
        </ul>
      </LegalSection>

      <LegalSection id="p-lawful-bases" title="5. Legal Bases">
        <p>
          Where a legal basis is required for processing (for example under GDPR-style laws
          where they apply to you), we rely on the basis that fits the purpose:{" "}
          <strong>contract performance</strong> (providing the account, subscription and
          translations you purchased), <strong>legitimate interests</strong> (operating,
          securing and improving the service), <strong>legal obligations</strong> (such as
          financial record-keeping), and <strong>consent</strong> where required for optional
          processing, which you may withdraw where applicable. We do not claim compliance with
          any specific regime beyond what applies to our verified operating jurisdiction ({JURISDICTION}).
        </p>
      </LegalSection>

      <LegalSection id="p-sharing" title="6. Sharing and Third-Party Providers">
        {/* <p>
          We use a small number of providers to run Koma. Each processes only the data needed
          for its role:
        </p> */}
        <p>
          Koma uses a small number of trusted service providers to operate its website and translation features. Supabase manages your account, sign-in sessions, credits and subscription records. Dodo Payments handles payments and subscriptions. Our hosting providers run the website and translation backend and may collect operational logs. Depending on the configuration, AI and translation providers such as Groq, OpenAI, LibreTranslate or deep-translator-based services may process extracted text or image data to generate translations. Google provides the information needed for Google sign-in, such as your name, email and profile picture. Each provider receives only the data needed to perform its service. We do not share your data with these providers for their own marketing purposes.</p>
        {/* <ul>
          <li>
            <strong>Supabase</strong> — authentication and database. Stores your account
            profile, credits, subscription records and credit ledger described in section 2,
            and manages Google sign-in sessions.
          </li>
          <li>
            <strong>Dodo Payments</strong> — payments and subscriptions. Hosts checkout,
            charges your payment method, and sends our server signed webhook events (payment
            and subscription status) that we verify before updating credits.
          </li>
          <li>
            <strong>Hosting providers</strong> — the infrastructure that hosts this website
            and the translation backend, and that captures the operational logs described in
            section 2 and section 9.
          </li>
          <li>
            <strong>AI / translation providers</strong> — where configured, providers such as
            Groq, OpenAI, LibreTranslate, or a deep-translator-based endpoint process extracted
            text (and, for image-capable configurations, image data) solely to produce your
            translation. The provider configured for a deployment determines what is sent.
          </li>
          <li>
            <strong>Google</strong> — sign-in. Google provides your email, name and profile
            picture as described in section 2, under Google’s own terms and privacy policy.
          </li>
        </ul> */}
        <p>
          We do not share your data with these providers for their own marketing purposes, and
          we do not use providers that Koma does not actually use for a given purpose.
        </p>
      </LegalSection>

      <LegalSection id="p-no-sale" title="7. Data We Do Not Sell">
        <p>
          <strong>Koma does not sell users’ personal information</strong>, and does not share
          it for third-party advertising or data-broker purposes.
        </p>
      </LegalSection>

      <LegalSection id="p-transfers" title="8. International Data Transfers">
        <p>
          Our providers (section 6) may process data in countries other than yours, and our
          operator is based in {JURISDICTION}. Where transfer safeguards are legally required
          for your region, we rely on the contractual and technical measures our providers put
          in place for their services. By using Koma you understand your data may be processed
          internationally as described here.
        </p>
      </LegalSection>

      <LegalSection id="p-retention" title="9. Data Retention">
        <ul>
          <li>
            <strong>Account data</strong> (profile, session records): kept while your account
            is active, and afterwards only as needed for legitimate operational purposes or
            legal obligations.
          </li>
          <li>
            <strong>Payment and subscription records:</strong> kept according to applicable
            financial and legal retention requirements, including Dodo identifiers needed for
            reconciliation.
          </li>
          <li>
            <strong>Credit records:</strong> kept while needed to maintain your balance and
            reconcile payments for your account.
          </li>
          <li>
            <strong>Temporary comic images and processing files:</strong> exist on the
            processing server while a translation is produced and, afterwards, only for the
            deployment’s configured retention window, subject to the deletion requirement in
            section 3. They are never kept as a user-facing history or gallery.
          </li>
          <li>
            <strong>Operational logs:</strong> written to the hosting environment’s log
            output and retained according to that hosting/logging policy, which varies by
            deployment. Koma’s application does not configure a fixed log-retention period in
            code, so no fixed period is promised here.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="p-security" title="10. Security">
        <p>
          We apply reasonable technical and organizational measures appropriate to the data
          involved, including: Google-managed passwords (we hold none), secure session
          handling for sign-in, database Row Level Security so users can access only their
          own account rows, server-side-only access for credit and subscription changes,
          signature verification of payment webhooks before any credit is granted, and keeping
          service credentials and provider API keys only on servers — never in browser code.
          No system is completely secure, and we cannot guarantee absolute security.
        </p>
      </LegalSection>

      <LegalSection id="p-cookies" title="11. Cookies and Local Storage">
        <p>
          This website uses only cookies necessary for sign-in and session management (set by
          our authentication provider when you use Google sign-in) and for essential website
          functionality. We do not currently use advertising cookies or third-party analytics
          cookies on this website. The Koma browser extension separately stores its own
          session information in the browser extension’s local storage area on your device;
          that storage is used only by the extension. You can clear cookies and local storage
          in your browser at any time, which will sign you out.
        </p>
      </LegalSection>

      <LegalSection id="p-rights" title="12. Your Privacy Rights">
        <p>
          Depending on where you live and what laws apply, you may have the right to access
          your personal data, correct inaccurate data, delete your account and data, receive a
          portable copy of your data where applicable, restrict or object to certain
          processing, and withdraw consent where processing was based on consent. To exercise
          these rights, contact us at <strong>{SUPPORT_EMAIL}</strong>. You can also delete
          your account directly from your account page at any time; deletion removes your
          profile, credit balance and subscription records from our database (note that
          deleting your account does not by itself cancel billing with Dodo Payments — cancel
          first, or ask us for help). Some transaction records may be kept where required for
          legal or financial obligations.
        </p>
      </LegalSection>

      <LegalSection id="p-children" title="13. Children">
        <p>
          Koma is not directed at children, and you must meet the minimum age required by the
          laws that apply to you to create an account ([minimum age to be confirmed for the
          verified operating jurisdiction] before launch). We do not knowingly collect personal
          data from children below that age; if you believe a child has provided us data,
          contact us and we will delete it.
        </p>
      </LegalSection>

      <LegalSection id="p-updates" title="14. Policy Updates">
        <p>
          We may update this policy when our practices change. The “Last updated” date at the
          top will change, and material changes will be highlighted on this page. Continued use
          of Koma after an update takes effect means you accept the updated policy.
        </p>
      </LegalSection>

      <LegalSection id="p-contact" title="15. Contact">
        <p>
          Privacy questions or rights requests: <strong>{SUPPORT_EMAIL}</strong>. Operator:{" "}
          {OPERATOR} ({JURISDICTION}).
        </p>
      </LegalSection>
    </LegalPage>
  );
}
