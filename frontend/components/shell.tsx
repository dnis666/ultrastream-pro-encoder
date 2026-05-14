"use client";

import Link from "next/link";
import { Activity, Clapperboard, UploadCloud } from "lucide-react";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";

const links = [
  { href: "/", label: "Library", icon: Clapperboard },
  { href: "/upload", label: "Ingest", icon: UploadCloud },
  { href: "/benchmark", label: "Benchmark", icon: Activity },
  { href: "/analysis", label: "Analysis", icon: Activity },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="min-h-screen bg-ink text-slate-100">
      <header className="sticky top-0 z-30 border-b border-line bg-ink/92 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded bg-signal font-black">SW</span>
            <span className="text-lg font-semibold tracking-normal">UltraStream Compress</span>
          </Link>
          <nav className="flex items-center gap-1">
            {links.map((link) => {
              const Icon = link.icon;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={clsx(
                    "flex h-10 items-center gap-2 rounded px-3 text-sm text-slate-300 transition hover:bg-white/[0.08] hover:text-white",
                    pathname === link.href && "bg-white/10 text-white"
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span className="hidden sm:inline">{link.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main>{children}</main>
    </div>
  );
}
