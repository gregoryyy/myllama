// The line where a branched chat starts: "Branched from <chat>" (or a deleted chat). Split out of ChatView.
import { navigate } from "../../router.ts";
import { IconBranch } from "../ui/icons.tsx";

export function BranchDivider({ origin }: { origin: { conversationId: string; title: string | null } }) {
  return (
    <div className="flex items-center gap-3 text-xs text-neutral-500">
      <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
      <IconBranch size={13} />
      {origin.title ? (
        <span>
          Branched from{" "}
          <a
            href={`/c/${origin.conversationId}`}
            onClick={(e) => {
              e.preventDefault();
              navigate(`/c/${origin.conversationId}`);
            }}
            className="underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200"
          >
            {origin.title}
          </a>
        </span>
      ) : (
        <span>Branched from a deleted chat</span>
      )}
      <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
    </div>
  );
}
