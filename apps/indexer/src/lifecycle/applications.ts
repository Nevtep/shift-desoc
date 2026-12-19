export type ApplicationStatus = "pending" | "approved" | "rejected" | "withdrawn";

/** Position and credential applications leave `pending` once; a replayed or late event never reopens or flips one. */
export function nextApplicationStatus(current: ApplicationStatus, outcome: "rejected" | "withdrawn"): ApplicationStatus {
  return current === "pending" ? outcome : current;
}
