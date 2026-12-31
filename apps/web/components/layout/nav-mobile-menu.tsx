"use client";

import Link from "next/link";
import type { Route } from "next";
import { Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { getI18n } from "../../lib/i18n";
import { LanguageSelector } from "./language-selector";

/** Hamburger menu for phones (hidden from md up, where the inline nav is shown). */
export function NavMobileMenu() {
  const t = getI18n().layout;
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const items: { href: Route; label: string }[] = [
    { href: "/communities", label: t.navCommunities },
    { href: "/requests", label: `${t.navGovernance}: ${t.navRequests}` },
    { href: "/drafts", label: `${t.navGovernance}: ${t.navDrafts}` },
    { href: "/governance/proposals", label: `${t.navGovernance}: ${t.navProposals}` },
    { href: "/engagements", label: t.navEngagements },
    { href: "/marketplace", label: t.navMarketplace },
    { href: "/profile", label: t.navProfile }
  ];

  useEffect(() => {
    if (!isOpen) return;
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setIsOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className="relative md:hidden">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-controls="mobile-nav-panel"
        aria-label={isOpen ? t.menuCloseAria : t.menuOpenAria}
        className="flex size-10 cursor-pointer items-center justify-center rounded-lg border border-border bg-background/80 text-primary transition-colors hover:text-primaryDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary md:hidden"
      >
        {isOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
      </button>
      {isOpen ? (
        <div
          id="mobile-nav-panel"
          className="absolute right-0 top-full z-50 mt-2 w-[min(18rem,calc(100vw-2rem))] rounded-lg border border-border bg-background py-2 shadow-lg"
        >
          <nav className="flex flex-col">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setIsOpen(false)}
                className="break-words px-4 py-3 text-sm font-bold text-primary transition-colors hover:bg-muted hover:text-primaryDark focus-visible:bg-muted focus-visible:outline-none"
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="px-4 pb-1 pt-2">
            <LanguageSelector />
          </div>
        </div>
      ) : null}
    </div>
  );
}
