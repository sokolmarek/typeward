import { SearchX, Trash2, Users } from "lucide-solid";
import type { Component } from "solid-js";
import { Button } from "~/components/primitives/Button";

export const EmptyFilterState: Component<{ onClear: () => void }> = (props) => (
  <div class="flex flex-col items-center gap-3 py-16 text-center">
    <div
      class="flex h-12 w-12 items-center justify-center rounded-2xl"
      style={{ background: "var(--color-control-fill)" }}
    >
      <SearchX size={20} class="text-fg-3" />
    </div>
    <div>
      <div class="text-base font-semibold text-fg-1">No projects match</div>
      <div class="mt-0.5 text-sm text-fg-3">
        Nothing here for the current filter and search.
      </div>
    </div>
    <Button variant="secondary" size="sm" onClick={props.onClear}>
      Clear filters
    </Button>
  </div>
);

export const SharedComingSoonState: Component = () => (
  <div class="flex flex-col items-center gap-3 py-16 text-center">
    <div
      class="flex h-12 w-12 items-center justify-center rounded-2xl"
      style={{ background: "var(--color-control-fill)" }}
    >
      <Users size={20} class="text-fg-3" />
    </div>
    <div>
      <div class="text-base font-semibold text-fg-1">
        Nothing shared with you yet
      </div>
      <div class="mt-0.5 text-sm text-fg-3">
        Sharing and collaboration are coming soon.
      </div>
    </div>
  </div>
);

export const TrashEmptyState: Component = () => (
  <div class="flex flex-col items-center gap-3 py-16 text-center">
    <div
      class="flex h-12 w-12 items-center justify-center rounded-2xl"
      style={{ background: "var(--color-control-fill)" }}
    >
      <Trash2 size={20} class="text-fg-3" />
    </div>
    <div>
      <div class="text-base font-semibold text-fg-1">Trash is empty</div>
      <div class="mt-0.5 text-sm text-fg-3">
        Projects you move to the trash can be restored or deleted permanently.
      </div>
    </div>
  </div>
);

