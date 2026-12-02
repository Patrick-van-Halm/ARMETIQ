/** Matches an open shadcn dialog; shortcuts and autofocus stay out of the page behind it. */
export const openDialogSelector = '[data-slot="dialog-content"]';

export function isDialogOpen() {
  return document.querySelector(openDialogSelector) !== null;
}
