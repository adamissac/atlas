import { config } from "@atlas/core";
import { Card } from "@/components/ui";

export const metadata = { title: "Terms" };

export default function TermsPage() {
  const n = config.productName;
  return (
    <Card className="space-y-3 p-5 text-[13px] leading-relaxed">
      <h1 className="text-base font-semibold">Terms of use</h1>
      <p>{n} is in early testing and provided as is. You are responsible for the emails you approve and send, and for following the rules of the services you connect (Google, OpenAI) and applicable anti-spam laws.</p>
      <p>Do not use {n} to send unsolicited bulk email, to harass anyone, or to collect data you are not allowed to collect. We may suspend accounts that do.</p>
      <p>AI usage through your own OpenAI API key is billed to you by OpenAI. {n} stops at the spending cap you set but cannot guarantee provider pricing.</p>
    </Card>
  );
}
