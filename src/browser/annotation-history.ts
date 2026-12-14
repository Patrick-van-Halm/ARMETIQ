type History<T> = {
  past: T[];
  present: T;
  future: T[];
  editId?: number | undefined;
};

export const newAnnotationHistory = <T>(present: T): History<T> => ({
  past: [],
  present,
  future: [],
});

export function recordAnnotationChange<T>(
  history: History<T>,
  present: T,
  editId?: number,
): History<T> {
  return {
    past:
      editId !== undefined && editId === history.editId
        ? history.past
        : [...history.past, history.present].slice(-50),
    present,
    future: [],
    editId,
  };
}

export function moveAnnotationHistory<T>(
  history: History<T>,
  direction: "undo" | "redo",
): History<T> {
  if (direction === "undo") {
    const present = history.past.at(-1);
    return present === undefined
      ? history
      : {
          past: history.past.slice(0, -1),
          present,
          future: [history.present, ...history.future],
        };
  }
  const [present, ...future] = history.future;
  return present === undefined
    ? history
    : { past: [...history.past, history.present], present, future };
}
