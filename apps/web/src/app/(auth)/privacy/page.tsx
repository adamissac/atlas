import { config } from "@atlas/core";
import { Card } from "@/components/ui";

export const metadata = { title: "Privacy policy" };

export default function PrivacyPage() {
  const n = config.productName;
  return (
    <Card className="space-y-3 p-5 text-[13px] leading-relaxed">
      <h1 className="text-base font-semibold">Privacy policy</h1>
      <p>{n} helps you research people and opportunities and draft emails you approve. This page explains what data {n} handles and why.</p>
      <h2 className="font-semibold">What we store</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Your account: email, name and sign-in details (managed by our authentication provider, Supabase).</li>
        <li>What you create: projects, prompts, uploaded documents, research results, drafts and settings.</li>
        <li>Connected accounts: encrypted access tokens for Gmail and, if you add one, your own OpenAI API key.</li>
        <li>From Gmail: messages relevant to your projects (replies and past correspondence with the people you research), used for duplicate checks and your project inbox.</li>
      </ul>
      <h2 className="font-semibold">Google user data</h2>
      <p>{n} uses Gmail access only to: read message metadata and relevant messages to avoid emailing someone twice and to show replies; create drafts in your mailbox; and send an email only after you approve that exact draft. {n}&apos;s use and transfer of information received from Google APIs adheres to the <a className="text-accent underline" href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. We do not sell Google user data, use it for advertising, or use it to train AI models. Gmail content is sent to an AI model only when needed to write or analyse a draft for you, using the AI connection you chose.</p>
      <h2 className="font-semibold">Isolation and security</h2>
      <p>Each account has its own private workspace. Tokens are encrypted at rest. Documents are stored in private storage that only your workspace can reach through the app.</p>
      <h2 className="font-semibold">Your controls</h2>
      <p>You can disconnect Gmail or an AI connection at any time (we revoke the token), and delete your account in Settings, which permanently deletes your workspace, documents and connected-account tokens.</p>
    </Card>
  );
}
