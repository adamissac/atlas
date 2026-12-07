/** Shown instead of the app when the database is older than this version of Atlas. Nothing is lost: the data is untouched. */
export function SchemaBehind({ missing, applied }: { missing: string[]; applied: string | null }) {
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-md rounded-lg border border-line bg-panel p-5">
        <h1 className="text-base font-semibold">Atlas is waiting for a database update</h1>
        <p className="mt-2 text-[13px] text-muted">
          This version of Atlas needs {missing.length} database {missing.length === 1 ? "update" : "updates"} that haven&apos;t run yet.
          Your data is safe and unchanged. The updates run on their own during the next deploy, or right away when you run{" "}
          <code className="rounded bg-line/50 px-1">./atlas update</code> on your Mac.
        </p>
        <p className="mt-3 text-xs text-muted">Database is at {applied ?? "nothing yet"}; needs {missing.join(", ")}.</p>
      </div>
    </div>
  );
}
