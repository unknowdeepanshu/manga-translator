"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { Reveal } from "./reveal";

const FAQS: { q: string; a: string }[] = [
  {
    q: "What is Koma?",
    a: "Koma is a Chrome extension that translates manhwa pages directly in your browser. It detects comic images on the page, translates their text, and shows the translation as an overlay — so you can keep reading on the sites you already use, without downloading pages or using a separate image editor.",
  },
  {
    q: "How does Koma translate manhwa?",
    a: "Install the extension, open a manhwa page, and select the images you want to translate. Choose your target language and Koma processes each image — detecting the text, translating it, and displaying the result as an overlay on the original artwork. You can also adjust translated text right in the page with Koma's text editor.",
  },
  {
    q: "Does Koma support manga?",
    a: "Not yet. Manhwa is the only format supported today. Manga support is planned for a future update and will be announced when it is ready — we don't want to promise features before they actually work.",
  },
  {
    q: "Does Koma support manhua?",
    a: "Not yet. Like manga, manhua support is planned for future updates. Today, Koma supports manhwa.",
  },
  {
    q: "Which languages are supported?",
    a: "The source language of a page is detected automatically (Korean manhwa is the primary case today). You can translate into English, Español, Français, Deutsch, Português, Italiano, Bahasa Indonesia, Tiếng Việt, ไทย, 日本語, 한국어, or 简体中文.",
  },
  {
    q: "How do image translation credits work?",
    a: "Plans include a monthly credit allowance — Basic: 3,000 credits ($6.99/month), Plus: 9,000 credits ($14.99/month), Pro: 16,000 credits ($26/month). Your subscription and credit balance are updated after your payment is successfully confirmed, and your balance is shown on your account page.",
  },
  {
    q: "Does one image consume one credit?",
    a: "Yes. One successfully translated image consumes one credit. If an image fails to translate, it isn't treated as a successful translation.",
  },
  {
    q: "Can I buy more credits?",
    a: "Yes. In addition to your monthly plan credits (added on every successful renewal), you can purchase additional credits through the available top-up options. Top-up amounts and prices are shown where top-ups are offered, and your balance updates after the payment is successfully confirmed.",
  },
  {
    q: "Can I cancel my subscription?",
    a: "Yes. You can manage or cancel your subscription from your account page. Cancellation stops future renewals; you keep access until the end of the current billing period.",
  },
  {
    q: "Does Koma store my comic images?",
    a: "No. Koma does not permanently store comic images — not in a database, not in cloud storage, and this website has no image gallery or history. Images are processed temporarily to produce the translation and then discarded. See the Privacy Policy for details.",
  },
  {
    q: "Does Koma save my reading history?",
    a: "No. Koma does not build a reading history or translation history for you. Your account page only shows your profile, subscription, and credit balance.",
  },
  {
    q: "Do I need a Google account?",
    a: "Yes. Koma uses Google sign-in only — no passwords to manage, and no separate registration form. Your first Google sign-in creates your Koma account automatically.",
  },
  {
    q: "Does Koma work on every manhwa website?",
    a: "Koma works on pages whose comic images it can detect and access in your browser — which covers most manhwa reading sites. Some sites protect their images in ways that block any browser tool from accessing them; in those cases Koma will tell you it couldn't process that image rather than failing silently.",
  },
  {
    q: "Will Koma support more comic formats in the future?",
    a: "Yes — manga, manhua, and additional comic formats are planned for future updates. Manhwa is the supported format today, and we'll make new formats available only when they genuinely work.",
  },
];

function FaqItem({
  faq,
  open,
  onToggle,
  id,
}: {
  faq: { q: string; a: string };
  open: boolean;
  onToggle: () => void;
  id: string;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-koma-border bg-koma-panel">
      <h3>
        <button
          type="button"
          id={`${id}-button`}
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          onClick={onToggle}
          className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left text-[15px] font-medium text-koma-ink transition-colors hover:bg-koma-sand-soft/60"
        >
          {faq.q}
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-koma-accent transition-transform duration-300 ${open ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={`${id}-panel`}
            role="region"
            aria-labelledby={`${id}-button`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.3, ease: [0.21, 0.6, 0.35, 1] }}
          >
            <p className="px-5 pb-5 text-sm leading-relaxed text-koma-muted">{faq.a}</p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function FaqSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 px-4 sm:px-6">
      {FAQS.map((faq, i) => (
        <Reveal key={faq.q} delay={Math.min(i * 0.03, 0.2)}>
          <FaqItem
            id={`faq-${i}`}
            faq={faq}
            open={openIndex === i}
            onToggle={() => setOpenIndex(openIndex === i ? null : i)}
          />
        </Reveal>
      ))}
    </div>
  );
}
