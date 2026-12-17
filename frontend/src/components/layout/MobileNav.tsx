import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { Building2, ChevronDown, LayoutDashboard, Menu, Store, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { isGroup, type NavSection } from './nav';

type SalesPointLink = { id: string; name: string };

const row =
  'flex w-full items-center justify-between px-4 py-3 text-left text-sm text-slate-800 active:bg-slate-100';

export function MobileNav({
  sections,
  unpaid,
  salesPoints,
}: {
  sections: NavSection[];
  unpaid: number;
  salesPoints: SalesPointLink[];
}) {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  // Close the drawer whenever the page changes.
  useEffect(() => setOpen(false), [pathname]);

  const go = (to: string) => {
    nav(to);
    setOpen(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label="Open menu"
        className="flex h-10 w-10 items-center justify-center rounded-md text-white outline-none hover:bg-white/10"
      >
        <Menu className="h-6 w-6" />
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />

        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex w-[85vw] max-w-sm flex-col bg-white shadow-xl outline-none"
        >
          <div className="flex items-center justify-between bg-gradient-to-r from-blue-900 to-indigo-800 px-4 py-3 text-white">
            <Dialog.Title className="flex items-center gap-2 text-sm font-bold">
              <Building2 className="h-5 w-5" />
              Koraf Hotels
            </Dialog.Title>

            <Dialog.Close aria-label="Close menu" className="rounded p-1 hover:bg-white/10">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>

          <nav className="flex-1 overflow-y-auto pb-6">
            <button type="button" className={cn(row, 'font-medium')} onClick={() => go('/')}>
              <span className="flex items-center gap-2">
                <LayoutDashboard className="h-4 w-4 text-slate-500" />
                Dashboard
              </span>
            </button>

            {sections.map((section) => {
              const Icon = section.icon;
              const sectionOpen = openSection === section.label;

              return (
                <div key={section.label} className="border-t">
                  <button
                    type="button"
                    aria-expanded={sectionOpen}
                    className={cn(row, 'font-semibold')}
                    onClick={() => {
                      setOpenSection(sectionOpen ? null : section.label);
                      setOpenGroup(null);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-blue-700" />
                      {section.label}
                    </span>
                    <ChevronDown className={cn('h-4 w-4 transition-transform', sectionOpen && 'rotate-180')} />
                  </button>

                  {sectionOpen && (
                    <div className="bg-slate-50 pb-1">
                      {section.items.map((it) =>
                        isGroup(it) ? (
                          <div key={it.label}>
                            <button
                              type="button"
                              aria-expanded={openGroup === it.label}
                              className={cn(row, 'pl-8 font-medium')}
                              onClick={() => setOpenGroup(openGroup === it.label ? null : it.label)}
                            >
                              {it.label}
                              <ChevronDown
                                className={cn('h-4 w-4 transition-transform', openGroup === it.label && 'rotate-180')}
                              />
                            </button>

                            {openGroup === it.label &&
                              it.children.map((c) => (
                                <button
                                  key={c.to}
                                  type="button"
                                  className={cn(row, 'pl-12 text-slate-600')}
                                  onClick={() => go(c.to)}
                                >
                                  {c.label}
                                </button>
                              ))}
                          </div>
                        ) : (
                          <div key={it.to}>
                            <button type="button" className={cn(row, 'pl-8 font-medium')} onClick={() => go(it.to)}>
                              {it.label}
                              {it.badge === 'unpaid' && unpaid > 0 && (
                                <span className="rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">
                                  {unpaid}
                                </span>
                              )}
                            </button>

                            {it.to === '/sales-points' &&
                              salesPoints.map((sp) => (
                                <button
                                  key={sp.id}
                                  type="button"
                                  className={cn(row, 'justify-start gap-2 pl-12 text-slate-600')}
                                  onClick={() => go(`/pos?salesPoint=${sp.id}`)}
                                >
                                  <Store className="h-3.5 w-3.5" />
                                  {sp.name}
                                </button>
                              ))}
                          </div>
                        ),
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}