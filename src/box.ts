// discord's boxes (modals): what one looks like when the bot opens it, and reading what was typed in it when it comes back

import type { Interaction } from "./commands.ts";

export interface Box {
  custom_id: string;
  title: string;
  components: unknown[];
}

// discord nests the typed words in rows, or in a label on newer clients
export function boxValue(event: Interaction, field: string): string {
  for (const row of event.data?.components ?? []) {
    for (const input of [...(row.components ?? []), ...(row.component ? [row.component] : [])]) {
      if (input.custom_id === field) return input.value ?? "";
    }
  }
  return "";
}
