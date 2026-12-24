import type { Metadata } from "next";
import { LegalPage, LegalSection, type TocItem } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "The terms governing your use of Koma, the manhwa translation service.",
};

// Placeholders — replace with verified details before launch (see README).
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "[support email to be added]";
const OPERATOR = "[legal operator name, registration details and address to be added]";
const JURISDICTION = "[operating jurisdiction to be added]";

const TOC: TocItem[] = [
  { id: "t-operator", label: "Service Operator" },
  { id: "t-eligibility", label: "Eligibility and Account" },
  { id: "t-scope", label: "Service Scope and AI Limitations" },
  { id: "t-billing", label: "Credits, Billing and Purchases" },
  { id: "t-refunds", label: "Refund Policy" },
  { id: "t-availability", label: "Service Availability and Processing Priority" },
  { id: "t-acceptable-use", label: "Acceptable Use" },
  { id: "t-content", label: "User Content and Copyright" },
  { id: "t-personal-use", label: "Personal Use" },
  { id: "t-third-party", label: "Third-Party Services" },
  { id: "t-disclaimer", label: "Disclaimer" },
  { id: "t-liability", label: "Limitation of Liability" },
  { id: "t-updates", label: "Updates to Terms" },
  { id: "t-termination", label: "Termination" },
  { id: "t-governing-law", label: "Governing Law" },
  { id: "t-contact", label: "Contact" },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      intro="Welcome to Koma, a manhwa translation service. These Terms of Service (“Terms”) govern your access to and use of the Koma website and Chrome extension, together the “Service”. By creating an account or using the Service, you agree to these Terms."
      lastUpdated="December 23, 2026"
      current="terms"
      toc={TOC}
    >
      <LegalSection id="t-operator" title="1. Service Operator">
        <p>
          The Service is operated by {OPERATOR}, operating under the laws of {JURISDICTION}. In
          these Terms, “Koma”, “we” and “us” refer to that operator, and “you” refers to the
          person using the Service.
        </p>
      </LegalSection>

      <LegalSection id="t-eligibility" title="2. Eligibility and Account">
        <ul>
          <li>
            <strong>Google sign-in only.</strong> Google authentication is the only supported
            way to register for and access an account. There are no Koma passwords and no
            separate registration form; your first Google sign-in creates your account.
          </li>
          <li>
            You must meet the applicable minimum age requirement in your jurisdiction
            ([minimum age to be confirmed for the verified operating jurisdiction]) and be
            able to form a binding contract, or use the Service with the permission of a
            parent or legal guardian.
          </li>
          <li>
            You are responsible for the security of your Google account and for all activity
            under your Koma account.
          </li>
          <li>
            We may restrict, suspend or terminate accounts involved in fraud, abuse, credit
            circumvention, or violations of these Terms.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="t-scope" title="3. Service Scope and AI Limitations">
        <p>
          <strong>Koma currently supports manhwa translation.</strong> Manga and manhua support
          are planned for future updates and are not currently available; nothing on this site
          should be read as claiming they are. When you select a page in the extension, Koma
          processes it through stages that may include: text detection; OCR (text recognition);
          text-region masking and related image processing (including removing original text
          where applicable); translation into your chosen target language; and display of the
          translated text through the browser extension as an overlay over the original page.
        </p>
        <p>Automated processing has limits you should expect:</p>
        <ul>
          <li>OCR may miss text, especially in handwriting, vertical or stylized lettering.</li>
          <li>Recognized text may be incorrect, and some text may remain untranslated.</li>
          <li>Translations may contain mistakes of meaning, tone, names or sound effects.</li>
          <li>Image masking and text removal may be imperfect, and some layouts may not render perfectly.</li>
          <li>Third-party AI/translation providers may refuse certain content.</li>
          <li>Performance depends on infrastructure and provider availability.</li>
        </ul>
        <p>
          Translations are reading assistance, not official translations, and are provided
          without any accuracy guarantee.
        </p>
      </LegalSection>

      <LegalSection id="t-billing" title="4. Credits, Billing and Purchases">
        <ul>
          <li>
            <strong>Paid subscriptions only.</strong> There is no free subscription plan and{" "}
            <strong>no automatic welcome-credit grant</strong>: creating an account does not
            add credits. Credits are added only after a successful subscription payment is
            confirmed.
          </li>
          <li>
            <strong>Monthly quotas.</strong> Each plan includes a monthly image-credit quota:
            Basic ($6.99/month) includes 3,000 credits, Plus ($14.99/month) includes 9,000
            credits, and Pro ($26/month) includes 16,000 credits. The applicable price and
            quota are also shown in Dodo Payments checkout at purchase. Renewing successfully
            adds that plan’s quota again for the new cycle.
          </li>
          <li>
            <strong>One credit per successfully translated image.</strong> One successfully
            translated image consumes one credit from your balance.
          </li>
          <li>
            <strong>Unused credits.</strong> Subscription renewals, cancellations and the
            treatment of unused credits are handled according to the terms displayed at
            checkout and in your account. Credits are tied to your account balance, and Koma
            does not currently run an automatic expiry sweep on unused credits, so unused
            credits remain on your account while it is active unless the terms displayed at
            checkout or in your account state a specific rule for that purchase. If credit
            expiration rules change, they will be stated on the pricing page and in these
            Terms before they take effect for already-granted credits.
          </li>
          <li>
            <strong>Additional top-ups.</strong> In addition to subscription credits, you may
            purchase additional credits through the top-up options available at checkout or in
            your account. Top-up amounts, prices and any applicable conditions are displayed
            with the option before purchase, and top-up credits are added after the payment is
            successfully confirmed.
          </li>
          <li>
            <strong>Payments.</strong> Subscriptions are billed monthly through{" "}
            <strong>Dodo Payments</strong> using its hosted checkout, and renew automatically
            until cancelled. Koma never stores your card details. You authorize Dodo Payments
            to charge your payment method for the plan price (plus applicable taxes) at the
            start of each cycle.
          </li>
          <li>
            <strong>Failed payments and renewals.</strong> If a renewal payment fails, no new
            credits are granted for that cycle, and your subscription may be placed on hold or
            past due under Dodo Payments’ processes until payment succeeds or the subscription
            ends. Credits are granted only on confirmed successful payments.
          </li>
          <li>
            <strong>Cancellation.</strong> You may cancel at any time from your account page
            or via the subscription-management link provided by Dodo Payments. Cancelling
            stops future renewals; your paid period runs until its end date.
          </li>
          <li>Credits cannot be transferred between accounts, sold, or exchanged for money.</li>
        </ul>
      </LegalSection>

      <LegalSection id="t-refunds" title="5. Refund Policy">
        <ul>
          <li>
            <strong>How to request a refund:</strong> contact us at <strong>{SUPPORT_EMAIL}</strong>{" "}
            with the email address on your account and the payment reference from your Dodo
            receipt. We will review requests under this policy and applicable law.
          </li>
          <li>
            <strong>Unused credits:</strong> where a payment is refunded, credits granted for
            that payment may be reversed (deducted) from your balance. Refunds are not
            automatic merely because credits are unused.
          </li>
          <li>
            <strong>Cancellations are not refunds:</strong> cancelling stops future renewal
            charges and does not by itself refund amounts already paid for the current period.
          </li>
          <li>
            <strong>Our commitments:</strong> if credits were granted but the Service could
            not be used due to our error, or a charge was duplicated or made after a timely
            cancellation, we will refund the affected amount.
          </li>
          <li>
            <strong>Your rights:</strong> nothing in this section removes rights you have
            under applicable consumer-protection law, including mandatory refund or
            withdrawal rights where they apply. To the extent permitted by law, charges for
            completed billing periods in which credits were made available are otherwise
            non-refundable.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="t-availability" title="6. Service Availability and Processing Priority">
        <p>
          We aim to keep the Service available, but it is provided on an “as is” and “as
          available” basis. Interruptions may occur due to maintenance, backend capacity,
          third-party provider outages (including AI/translation providers and payment
          services), or events beyond our control.
        </p>
        <ul>
          <li>
            <strong>Processing queues and concurrency limits apply.</strong> Translation runs
            on shared, bounded infrastructure: requests may queue, and under load may be
            delayed or temporarily rejected with a retry indication. <strong>We do not promise
            unlimited or simultaneous processing.</strong>
          </li>
          <li>
            <strong>Fair use:</strong> we may throttle or queue abusive or automated traffic
            to protect the Service for other users.
          </li>
          <li>
            <strong>Processing priority:</strong> no plan currently changes processing
            priority or concurrency limits. If priority tiers are introduced, they will be
            described on the pricing page.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="t-acceptable-use" title="7. Acceptable Use">
        <p>You must not:</p>
        <ul>
          <li>Use the Service for unlawful purposes.</li>
          <li>Submit content you do not have the right to use.</li>
          <li>Redistribute copyrighted content unlawfully.</li>
          <li>Bypass credit restrictions or tamper with credit accounting.</li>
          <li>Circumvent security controls or attempt unauthorized access.</li>
          <li>Abuse API endpoints, including automated bulk extraction or scraping.</li>
          <li>Disrupt, overload or degrade the platform or its providers.</li>
          <li>Reverse engineer protected components of the Service except where the law expressly permits it.</li>
          <li>Impersonate others or provide false account information.</li>
        </ul>
      </LegalSection>

      <LegalSection id="t-content" title="8. User Content and Copyright">
        <ul>
          <li>
            You retain your rights in content you own or are authorized to use, and you are
            responsible for ensuring you have the necessary rights to submit it for processing.
          </li>
          <li>
            You grant Koma only the limited permission necessary to process the content you
            submit and return the requested translation result to you in the extension. We do
            not claim ownership of your content.
          </li>
          <li>
            <strong>Koma does not claim ownership of third-party manhwa</strong> and does not
            claim permission to distribute it. Koma is a translation utility,{" "}
            <strong>not a comic distribution platform</strong>, and it does not publish or host
            comic content for the public.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="t-personal-use" title="9. Personal Use">
        <p>
          Koma is intended for <strong>personal reading and translation assistance</strong> —
          translating pages while you read them, for your own understanding. You must respect
          the rights of copyright owners and applicable laws. Nothing in these Terms gives you
          permission to download, redistribute, publicly post, sell, or commercially exploit
          third-party comics or translations of them.
        </p>
      </LegalSection>

      <LegalSection id="t-third-party" title="10. Third-Party Services">
        <p>
          The Service depends on third parties, each under their own terms and privacy
          policies: <strong>Google</strong> (sign-in), <strong>Supabase</strong>
          (authentication and database), <strong>Dodo Payments</strong> (payments and
          subscriptions), <strong>hosting infrastructure</strong> for the website and backend,
          and <strong>AI/translation providers</strong> configured for processing. Koma also
          operates on pages hosted by third-party websites over whom we have no control; we
          are not responsible for their availability, legality or content.
        </p>
      </LegalSection>

      <LegalSection id="t-disclaimer" title="11. Disclaimer">
        <p>
          The Service is provided “as is” and “as available”, without warranties of any kind
          to the extent permitted by law. In particular, we do not warrant that translations
          will be accurate or complete, that OCR or masking will be error-free, that the
          Service will be uninterrupted, or that it will work on every website or with every
          image. Your use of translations is at your own risk.
        </p>
      </LegalSection>

      <LegalSection id="t-liability" title="12. Limitation of Liability">
        <p>
          To the maximum extent permitted by applicable law, Koma is not liable for indirect,
          incidental, special, consequential or punitive damages, or for losses arising from
          third-party websites, translation errors, provider outages or service interruptions.
          Nothing in these Terms limits liability that cannot legally be limited, and nothing
          removes mandatory consumer protections that apply to you.
        </p>
      </LegalSection>

      <LegalSection id="t-updates" title="13. Updates to Terms">
        <p>
          We may update these Terms from time to time. The “Last updated” date at the top will
          change and material changes will be highlighted on this page. Changes apply from the
          date stated. If you continue using the Service after changes take effect, you accept
          the updated Terms. Plan price or quota changes are announced on the pricing page and
          take effect from your next billing cycle.
        </p>
      </LegalSection>

      <LegalSection id="t-termination" title="14. Termination">
        <ul>
          <li>
            <strong>By you:</strong> you may delete your account at any time from your account
            page. Deleting your account does not by itself cancel a Dodo Payments subscription
            — cancel billing first or contact us for help.
          </li>
          <li>
            <strong>By Koma:</strong> we may suspend or terminate accounts that violate these
            Terms — including fraud, credit abuse, prohibited redistribution or unlawful use —
            with or without notice depending on severity. Provisions that by their nature
            should survive termination (such as liability and governing law) will survive.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="t-governing-law" title="15. Governing Law">
        <p>
          These Terms are governed by the laws of {JURISDICTION}, without regard to conflict-of-law
          rules. This does not remove mandatory consumer protections that apply to you in your
          country of residence, which remain unaffected.
        </p>
      </LegalSection>

      <LegalSection id="t-contact" title="16. Contact">
        <p>
          Questions about these Terms: <strong>{SUPPORT_EMAIL}</strong>. Operator: {OPERATOR} (
          {JURISDICTION}).
        </p>
      </LegalSection>
    </LegalPage>
  );
}
