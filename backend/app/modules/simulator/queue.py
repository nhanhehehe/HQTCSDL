"""Bridge the existing CLI scheduling/ACK queue rules to one workspace document."""

from copy import deepcopy

from app.modules.simulator.cli_bridge import DurableQueueStore


class WorkspaceQueue(DurableQueueStore):
    def __init__(self, workspace: dict):
        self.pending = deepcopy(workspace["pending"])
        self.quarantine = deepcopy(workspace["quarantine"])
        self.online_streak = int(workspace.get("online_streak", 0))
        self.released = deepcopy(workspace["released"])

    def save(self) -> None:
        # Web lưu queue + operation bằng một lần os.replace ở WorkspaceStore.
        pass

    def apply_outcomes(self, sent_entries: list[dict], outcomes: dict[int, dict]) -> dict[str, int]:
        old_quarantine_count = len(self.quarantine)
        counts = super().apply_outcomes(sent_entries, outcomes)
        sent_by_id = {entry["entry_id"]: entry for entry in sent_entries}
        for idx in range(old_quarantine_count, len(self.quarantine)):
            item = self.quarantine[idx]
            original = sent_by_id[item["entry_id"]]
            self.quarantine[idx] = {
                **original,
                "state": "quarantine",
                "reason": item["reason"],
                "quarantined_at": item["quarantined_at"],
            }
        for index, entry in enumerate(sent_entries):
            if outcomes[index]["action"] == "RELEASE":
                self.released.append(
                    {**entry, "state": "released", "reason": outcomes[index]["reason"]}
                )
        self.released = self.released[-500:]
        return counts

    def write_into(self, workspace: dict) -> None:
        workspace["pending"] = self.pending
        workspace["quarantine"] = self.quarantine
        workspace["released"] = self.released
        workspace["online_streak"] = self.online_streak
