import { config } from "@atlas/core";

export const dynamic = "force-dynamic";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-md bg-accent font-bold text-accent-fg">{config.productName[0]}</div>
          <span className="text-[15px] font-semibold">{config.productName}</span>
        </div>
        {children}
      </div>
    </main>
  );
}
