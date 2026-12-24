import { useEffect, useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { deleteNotice, groupNoticesByDay, severityLabel } from "../../banners/activityStore";
import type { StoredNotice } from "../../bff/store/types";
import { formatRelativeTime } from "../../lib/relativeTime";
import { useStudio } from "../../state/StudioContext";
import { CloseIcon } from "../icons";

interface ActivityCentreProps {
  isOpen: boolean;
  onClose: () => void;
}

const EMPTY_STATE_MESSAGE = "Nothing has happened yet in this workspace.";

export function ActivityCentre({ isOpen, onClose }: ActivityCentreProps) {
  const { loadNotices, saveNotices, removeNotice } = useStudio();
  const [notices, setNotices] = useState<StoredNotice[]>([]);
  const [groups, setGroups] = useState<{ label: string; items: StoredNotice[] }[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  // Load notices when the dialog opens. Ignore a late answer after close.
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void loadNotices().then((loaded) => {
      if (!active) return;
      setNotices(loaded);
      setGroups(groupNoticesByDay(loaded));
      setUnreadCount(loaded.filter((notice) => !notice.dismissed).length);
    });
    return () => {
      active = false;
    };
  }, [isOpen, loadNotices]);

  async function handleDismiss(id: string) {
    const updated = deleteNotice({ notices }, id).notices;
    setNotices(updated);
    setGroups(groupNoticesByDay(updated));
    setUnreadCount(updated.filter((notice) => !notice.dismissed).length);
    await removeNotice(id);
  }

  async function handleMarkAllRead() {
    const updated = notices.map((notice) => ({ ...notice, dismissed: true }));
    setNotices(updated);
    setGroups(groupNoticesByDay(updated));
    setUnreadCount(0);
    await saveNotices(updated);
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Activity centre"
      footer={
        unreadCount > 0 ? (
          <button
            type="button"
            className="button button--ghost"
            onClick={() => void handleMarkAllRead()}
          >
            Mark all read
          </button>
        ) : undefined
      }
    >
      {notices.length === 0 ? (
        <div className="activity__empty">
          <p>{EMPTY_STATE_MESSAGE}</p>
        </div>
      ) : (
        <div className="activity__list" role="list" aria-label="Activity history">
          {groups.map((group) => (
            <div key={group.label} className="activity__day-group">
              <p className="activity__day-label">{group.label}</p>
              {group.items.map((notice) => (
                <article
                  key={notice.id}
                  className={`activity__item activity__item--${notice.severity} ${notice.dismissed ? "activity__item--dismissed" : ""}`}
                  role="listitem"
                >
                  <div className="activity__item-main">
                    <div className="activity__item-header">
                      <span className={`activity__severity activity__severity--${notice.severity}`}>
                        {severityLabel(notice.severity)}
                      </span>
                      <h3 className="activity__item-title">{notice.title}</h3>
                      <time dateTime={notice.at} className="activity__time">
                        {formatRelativeTime(notice.at)}
                      </time>
                    </div>
                    {notice.detail && (
                      <p className="activity__item-detail">{notice.detail}</p>
                    )}
                    {notice.context && (
                      <p className="activity__item-context">{notice.context}</p>
                    )}
                  </div>
                  <div className="activity__item-actions">
                    {!notice.dismissed && (
                      <button
                        type="button"
                        className="activity__dismiss"
                        onClick={() => void handleDismiss(notice.id)}
                        aria-label={`Dismiss "${notice.title}"`}
                      >
                        <CloseIcon size={14} />
                        <span className="sr-only">Dismiss</span>
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
