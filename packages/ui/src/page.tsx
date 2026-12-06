// The frame every page of the app and its extensions shares: a scrolling area, one width from three,
// and one heading (icon, title, description, actions on the right). Also connection errors in plain
// words, for the pages that show a provider's or service's state.
import type { ComponentType, ReactNode, Ref } from "react";
import { IconChevronLeft } from "./icons.tsx";
import { navigate } from "./router.ts";
import { plainConnectionError } from "./util.ts";

/** "text" for reading and forms, "wide" for tables, graphs and side-by-side panels, "full" for the whole window. */
export type PageWidth = "text" | "wide" | "full";

const WIDTH: Record<PageWidth, string> = {
  text: "max-w-3xl",
  wide: "max-w-6xl",
  full: "max-w-none",
};

export interface PageLayoutProps {
  title: ReactNode;
  icon?: ComponentType<{ size?: number; className?: string }>;
  /** a line or two under the title, in plain words */
  description?: ReactNode;
  /** buttons and links on the right of the heading; they wrap under it on a narrow window */
  actions?: ReactNode;
  /** a link back above the title, e.g. to the project a view belongs to */
  back?: { label: string; to: string };
  width?: PageWidth;
  /** the scrolling element, for pages that scroll to a place themselves */
  scrollRef?: Ref<HTMLDivElement>;
  children?: ReactNode;
}

export function PageLayout({ title, icon: Icon, description, actions, back, width = "text", scrollRef, children }: PageLayoutProps) {
  return (
    <div ref={scrollRef} className="h-full overflow-y-auto">
      <div className={`mx-auto flex w-full flex-col gap-5 px-4 pb-16 pt-4 sm:px-6 ${WIDTH[width]}`}>
        <header className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            {back && (
              <a
                href={back.to}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  navigate(back.to);
                }}
                className="mb-2 inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
              >
                <IconChevronLeft size={15} /> {back.label}
              </a>
            )}
            <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
              {Icon && <Icon size={22} className="shrink-0 text-neutral-400 dark:text-neutral-500" />}
              <span className="min-w-0 flex-1 break-words">{title}</span>
            </h1>
            {description && <div className="mt-1 max-w-3xl text-sm text-neutral-500">{description}</div>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  );
}

/** An error in plain words, the original text in a tooltip; text this doesn't know is shown as it is. */
export function ConnectionError({ raw, className = "" }: { raw: string; className?: string }) {
  const plain = plainConnectionError(raw);
  if (!plain) return <span className={className}>{raw}</span>;
  return (
    <span className={`cursor-help underline decoration-dotted decoration-from-font underline-offset-2 ${className}`} title={raw}>
      {plain}
    </span>
  );
}
