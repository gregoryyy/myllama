// Calendar in the browser: Settings → Calendar.
import { defineWebExtension } from "@myllama/extension-api/web";
import { CalendarTab } from "./CalendarTab.tsx";

export default defineWebExtension({
  settingsTabs: [{ id: "calendar", label: "Calendar", after: "apis", Component: CalendarTab }],
});
