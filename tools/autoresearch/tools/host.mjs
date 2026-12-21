import { askCases } from "./host/ask-cases.mjs";
import { desktopCases } from "./host/desktop-cases.mjs";
import { managementCases } from "./host/management-cases.mjs";
import { webCases } from "./host/web-cases.mjs";

export const host = { ...managementCases, ...webCases, ...desktopCases, ...askCases };
