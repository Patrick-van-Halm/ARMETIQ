# Design guidelines

Read this before you add or change any UI in `src/`. It records the sizes, type, colors and patterns the app already uses, so a new screen looks like the rest of ARMETIQ. Use it with the UI quality rules and card rules in [`AGENTS.md`](../AGENTS.md).

## Core rule: same job, same look

Elements that do the same job look the same everywhere: same height, padding, gap, text size, icon size and color. A group header is never thinner than the rows it groups, and two lists of the same kind never use different heights.

Before you style an element:

1. Find the closest existing element that does the same job, using the tables below.
2. Reuse its component, or copy its height, padding, gap, text size and icon size.
3. If you change a shared size, update every element that does the same job, or note why it differs.

Prefer the components in [`src/components/ui`](../src/components/ui) over hand-built equivalents. Don't override their heights with `className`.

## Interaction: fewest actions, fastest access

Users should reach any frequent action quickly, with as few clicks as possible, and without leaving their current context.

### Minimum actions

- Count the clicks from where the user starts to the finished action. Remove every step that doesn't clarify a choice or prevent a meaningful mistake.
- Do the obvious thing on the first click. For example, clicking a workspace in "Other workspaces" opens it directly, with no confirmation step.
- Pick a sensible default and let the user change it afterwards, instead of asking up front.
- Ask for confirmation only for destructive actions that can't be undone. Prefer undo, or a toast with an action, over a confirmation dialog.
- Save settings as they change (`Switch`, `Select`) rather than with a separate Save button, unless several fields must be applied together.

### Quick access

- Show frequent actions where the user already is: in the row, the pane header or the composer. Don't hide them in a settings page or a nested menu.
- Row actions may appear on hover or focus, but must stay reachable by keyboard and through the context menu.
- Every action in a context menu should also be available elsewhere, through a visible control or a shortcut.
- Searchable lists, such as the workspace menu, filter as the user types and open the active item with `Enter`.

### Shortcuts

- Give each frequent action a keyboard shortcut. Existing examples: `Ctrl+O` open workspace, `Alt+R` open remote, `Alt+S` new stack, `Ctrl+B` browser, `Ctrl+D` favorite, `F2` rename, `Delete` close or remove, `Esc` close.
- Make shortcuts discoverable: show them with `Kbd` in buttons and menus, or in the control's hover label (see [Hover labels and details](#hover-labels-and-details)), and set `aria-keyshortcuts`.
- Search for existing shortcuts before adding one, so it doesn't clash. Reuse the same key for the same action in every place it applies.
- Don't capture shortcuts while the user is typing in an input, textarea or editor, unless the shortcut is meant for that field.

### Inline before modal

Prefer inline UI over dialogs. Use a modal only when it truly separates behaviour: the user must decide before anything else can continue (a permission request, a question from the agent), or the flow is a separate task with its own state that would crowd the current screen.

| Need | Use |
| --- | --- |
| Rename, edit one value | Inline edit in place (`F2`) |
| Show more detail about an item | Expand in place, a popover, or a side pane |
| Pick from a list | `Popover` or `Command` menu |
| Report a result | Toast |
| Report an error with a fix | `InlineError` next to the failed action |
| Short settings change | Inline control that saves immediately |
| Required decision, or a multi-step task with its own state | `Modal` |

When you do use a modal, keep it to one task, focus the first useful control, and support `Esc` and `Enter`.

## Foundations

### Color

Use the theme tokens from [`styles.css`](../src/styles.css). Don't use raw Tailwind palette colors (`amber-500`, `sky-400`) or hex values.

| Token | Use for |
| --- | --- |
| `foreground` / `muted-foreground` | Main text / secondary text, metadata, helper text, idle icons |
| `primary` | Item-kind icons (folder, stack), active state, progress, links to act on |
| `warning` | Waiting for the user, favorites |
| `success` | Completed or connected |
| `destructive` | Errors and destructive actions only |
| `card`, `border` | Card surfaces and dividers |
| `sidebar` | The sidebar background |
| `accent` | Hover and selected backgrounds (`hover:bg-accent/60`, `bg-accent`) |
| `popover` | Menus, popovers and anything floating |

### Radius

| Class | Use for |
| --- | --- |
| `rounded-md` | Rows, list items, small controls inside rows |
| `rounded-lg` | Cards, buttons, inputs, menus, alerts |
| `rounded-xl` | Dialogs |
| `rounded-full` | Status dots and badges on icons |

### Typography

| Role | Classes |
| --- | --- |
| Page or settings-section title | `text-lg font-semibold` |
| Pane, dialog or section heading | `text-sm font-semibold` |
| Item title inside a card or list | `text-sm font-medium` |
| Body and row text | `text-sm` |
| Helper, status and metadata text | `text-xs text-muted-foreground` |
| Field label in a settings form | `mb-1 text-xs font-normal text-muted-foreground` |
| Sidebar section heading | `text-[0.7rem] font-semibold tracking-wider uppercase text-muted-foreground` |
| Paths, IDs, commands | add `font-mono`, usually `text-xs` or `text-[0.7rem]` |
| Timestamps and counts | add `tabular-nums` |

Truncate single-line labels with [`ExtendingText`](../src/components/ui/extending-text.tsx), which shows the full text in place on hover. Give its flex parent `min-w-0`.

### Icons

Use `lucide-react` icons with `aria-hidden="true"` and a text label or `aria-label` on the control.

- Icon size follows text size: `size-4` with `text-sm`, `size-3.5` with `text-xs`, `size-3` inside `xs` buttons and `Kbd`.
- Give icons in flex rows `shrink-0`.
- Use the same icon for the same concept everywhere. See [Workspace icons](#workspace-icons).

### Spacing

Text never touches the edge of its container. Every bordered or filled surface (labels, pills, badges, chips, cards, popovers) has padding on all sides: at least `px-2` and `py-1`, and at least `h-7` for a single-line floating label. A floating label is never sized to a small trigger, such as a `size-5` status dot. Give it its own minimum height and center it on the trigger instead.

- Gap between an icon and its label: `gap-2` in rows, `gap-1.5` in compact controls.
- Card padding: `p-4`. Gap between stacked items in a section: `space-y-2` or `gap-3`.
- Conversation content, the composer and conversation errors share one column: `mx-auto max-w-3xl`, with `px-4 sm:px-6` on the transcript.

## Layout

### Pane headers and toolbars

| Bar | Height | Padding | Example |
| --- | --- | --- | --- |
| App header, sidebar header, pane header, dialog header | `h-12` | `px-4`, or `pr-2 pl-4` with trailing buttons | [`app-header.tsx`](../src/app-header.tsx), [`files-pane.tsx`](../src/workspace/files/files-pane.tsx), [`modal.tsx`](../src/components/ui/modal.tsx) |
| Secondary toolbar inside a pane (tabs, open file, annotator) | `h-9` | `px-2` to `px-3` | [`console-pane.tsx`](../src/workspace/console/console-pane.tsx), [`file-viewer.tsx`](../src/workspace/files/file-viewer.tsx) |
| Status strip | `h-7` | `px-3`, `text-xs text-muted-foreground` | [`browser-pane.tsx`](../src/browser/browser-pane.tsx) |

All bars use `flex shrink-0 items-center border-b border-border`. Every top-level header in the same row of panes is `h-12`, so their bottom borders line up.

Icon buttons in a header use `size="icon-sm"`. Pane toggles in [`pane-bar.tsx`](../src/workspace/pane-bar.tsx) are `size-7` to match.

### Dialogs

First check [Inline before modal](#inline-before-modal); most flows don't need a dialog. When one is needed, use [`Modal`](../src/components/ui/modal.tsx). It provides the `h-12` header, the title, and the Close button with `Esc`.

- Set width with `w-[min(<n>rem,calc(100%-2rem))]`: `28rem` for confirmations and short forms, `40rem` for dialogs with lists or tabs.
- Set a height only when the content scrolls: `h-[min(36rem,calc(100dvh-2rem))]`.
- Set `initialFocus` to the safest useful control, and `closeDisabled` while work is running.

### Cards

Follow the card rules in [`AGENTS.md`](../AGENTS.md). Two shapes exist:

- **Single card:** `rounded-lg border border-border bg-card p-4`, for example [`model-context-settings.tsx`](../src/settings/model-context-settings.tsx).
- **Card list:** `ul` with `divide-y divide-border rounded-lg border border-border bg-card`, and `p-4` on each `li`, for example [`settings-page.tsx`](../src/settings/settings-page.tsx). Use this for repeated items such as providers, skills and MCP servers.

## Rows and lists

| Element | Height | Padding and gap | Text | Icon |
| --- | --- | --- | --- | --- |
| Session row ([`session-row.tsx`](../src/workspace/session-row.tsx)) | `h-8` | `px-2.5 gap-2` | `text-sm` | `size-4` |
| Workspace group header in "Other workspaces" ([`other-workspace-sessions.tsx`](../src/workspace/other-workspace-sessions.tsx)) | `h-8` | `px-2.5 gap-2` | `text-sm font-medium` | `size-4` |
| Checkout row ([`worktree-row.tsx`](../src/worktree/worktree-row.tsx)) | `h-8` | `px-2 gap-2` | `text-xs font-medium` | `size-3.5` |
| Sidebar section heading, such as "Other workspaces" | `min-h-8` | `pl-2 gap-1` | sidebar heading style | `size-3.5` chevron |
| Multi-line item, such as a todo ([`todo-row.tsx`](../src/todos/todo-row.tsx)) | `min-h-8` | `px-2 py-1` | `text-sm` | none |
| File tree row ([`file-tree.tsx`](../src/workspace/files/file-tree.tsx)) | `h-7` | `pr-2 gap-1.5`, indent `0.75rem` per level | `text-sm` | `size-4` |
| Menu item (dropdown and context menu) | auto | `px-1.5 py-1 gap-1.5` | `text-sm` | `size-4` |
| Workspace menu item ([`workspace-menu-list.tsx`](../src/workspace/workspace-menu-list.tsx)) | auto | `py-1.5 gap-2.5` | `text-sm font-medium` + mono path | `size-4` |

Rules:

- A group header and the rows under it share one height. Mark the header with `font-medium` or an icon, not a smaller size.
- A row that can wrap uses `min-h-8` instead of `h-8`, so one line still matches its neighbours.
- Dense trees use `h-7` throughout. Don't mix `h-7` and `h-8` rows in one list.
- Indent child rows so their connecting line (`border-l border-border`) sits under the parent icon.
- Row states: hover `hover:bg-accent/60`, selected `bg-accent text-foreground`, disabled `opacity-60` with `cursor-default`.
- Actions inside a row use `size="icon-sm"` or `xs`, and may stay hidden until hover or focus. Keep them reachable by keyboard.

### Workspace icons

Use the same icon for a workspace kind everywhere: the workspace menu, the sidebar workspace button and "Other workspaces".

| Kind | Icon |
| --- | --- |
| Stack | `Layers`, `text-primary` |
| Remote folder (SSH or WSL) | `RemoteFolderIcon` from [`remote-folder-icon.tsx`](../src/workspace/remote/remote-folder-icon.tsx) |
| Local folder | `Folder`, `text-primary` (`FolderOpen` only for the current workspace button) |

## Controls

### Buttons

Use [`Button`](../src/components/ui/button.tsx) sizes rather than custom heights.

| Size | Height | Use for |
| --- | --- | --- |
| `xs` / `icon-xs` | `h-6` | Inline actions inside a row |
| `sm` / `icon-sm` | `h-7` | Most actions: settings rows, cards, toolbars, dialogs, the composer |
| `default` / `icon` | `h-8` | Standalone actions next to `h-8` inputs |
| `lg` / `icon-lg` | `h-9` | A page's primary action, such as in onboarding or an empty state |

- Variants: `default` for the one primary action, `outline` for secondary actions and recovery actions in errors and toasts, `ghost` for toolbar and icon buttons, `destructive` for deleting.
- Controls in one toolbar or one card share one size.
- Show a shortcut with [`Kbd`](../src/components/ui/kbd.tsx) inside the button, as the Modal's Close button does, or in its hover label, with `aria-keyshortcuts`.

### Inputs and forms

- Use [`Input`](../src/components/ui/input.tsx), `InputGroup`, `Textarea`, `Select` and `Switch`. Inputs are `h-8`. An input next to a button matches the button's height.
- Use `Switch` for settings that apply immediately and `Checkbox` for choices inside a form that is submitted.
- Label every field with `Label` and `htmlFor`. Put help text below the field in `text-xs text-muted-foreground` and link it with `aria-describedby`.
- Lay out settings fields in a grid with `gap-3`, as in [`settings-page.tsx`](../src/settings/settings-page.tsx).

### Tabs

Use [`Tabs`](../src/components/ui/tabs.tsx). The list is `h-8`. Use the `line` variant inside a pane and the default variant for a segmented choice. Terminal tabs in the console toolbar fill the `h-9` bar.

### Hover labels and details

Don't use native tooltips (the `title` attribute) or tooltip-style popups. Use `title` only where accessibility requires it, such as on an `iframe`. Show hover information with these components instead:

| Need | Use |
| --- | --- |
| Full text of a truncated label or path | [`ExtendingText`](../src/components/ui/extending-text.tsx): the text extends in place when it is cut off. |
| Name or shortcut of an icon button | `HoverCard` (300 ms delay), as in [`pane-bar.tsx`](../src/workspace/pane-bar.tsx). Put the shortcut in the card, e.g. "Send (Enter)". |
| Details over several lines, or a note on an element that isn't an icon button | [`HoverCard`](../src/components/ui/hover-card.tsx): a card that grows out of the element, like the context window card in [`context-meter.tsx`](../src/conversation/context-meter.tsx). |

Hover content never captures clicks or covers a control the user may want next: `HoverCard` ignores the pointer and waits a short moment before showing.

Hover content is a convenience, not the only route to information. Give icon buttons an `aria-label`, and keep every action and detail reachable by keyboard.

### Menus and popovers

Use `DropdownMenu`, `ContextMenu`, `Popover` and `Command`. They share `rounded-lg bg-popover p-1 shadow-md ring-1 ring-foreground/10`. Show shortcuts with `DropdownMenuShortcut` or `Kbd`, and put destructive items last with `variant="destructive"`.

## Feedback and states

### Status indicators

| State | Indicator |
| --- | --- |
| Working | `LoaderCircle` spinner, `size-3.5` in rows, `size-4` elsewhere |
| Waiting for an answer | `size-2.5 rounded-full bg-warning` dot |
| Unread | `size-2.5 rounded-full` dot in `primary` |
| Failed | `text-destructive` icon or text |

Every indicator has `sr-only` text, such as "Working" or "Waiting for your answer". Spinners use `animate-spin motion-reduce:animate-none`, and pulses use `animate-pulse motion-reduce:animate-none`.

### Loading, empty and error states

- **Loading:** a spinner and a short `text-xs text-muted-foreground` message with `role="status"`. Don't put it in a card.
- **Empty:** one `text-sm text-muted-foreground` sentence that says what is missing. Center it in the pane when the whole pane is empty, and include the primary action if there is one.
- **Inline error:** [`InlineError`](../src/components/ui/inline-error.tsx) pairs the message with one `outline` recovery action. Use `compact` inside narrow panels.
- **Transient result:** `useToast().show` from [`toast.tsx`](../src/components/ui/toast.tsx). Errors stay until dismissed, while success and info time out. Give each toast a stable `id` so repeats replace each other.

### Focus

Buttons and inputs from `components/ui` already show `focus-visible:ring-3 ring-ring/50`. For custom controls:

- Rows and items in a scrolling list: `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`, so the ring isn't clipped.
- Full-width sidebar buttons: `focus-visible:-outline-offset-2`.

Never remove the focus style without replacing it.

## Known deviations

These spots break the rules above. Don't copy them. Fix them when you work on that code:

- [`subagent-panel.tsx`](../src/conversation/subagent-panel.tsx) uses `bg-amber-500` for "Waiting" instead of `bg-warning`.
- [`file-tree.tsx`](../src/workspace/files/file-tree.tsx) uses `text-sky-400/80`, and the unread dot in [`session-row.tsx`](../src/workspace/session-row.tsx) uses a `from-primary to-sky-500` gradient.
- Some spinners use `motion-safe:animate-spin` and others use `animate-spin motion-reduce:animate-none`. Both respect reduced motion; use the second for new code.
- Custom focus rings vary between `ring-1`, `ring-2` and `ring-3`. Use the focus rules above for new code.

## Checking a change

Search for elements that do the same job and confirm they still match. Then check the result in the running app, including hover, focus, loading, empty and error states and a narrow window, as described in the UI validation gate in [`AGENTS.md`](../AGENTS.md).
