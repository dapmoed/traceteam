/** List of replan conflicts after an availability change (T25). */
import type { ReplanConflict } from '../../application/calendarChanges';

export interface ScheduleConflictsProps {
  conflicts: ReplanConflict[];
  /** Task ids whose move is selected. */
  selected: string[];
  onToggle: (taskId: string) => void;
}

export function ScheduleConflicts({ conflicts, selected, onToggle }: ScheduleConflictsProps) {
  if (conflicts.length === 0) {
    return (
      <p className="muted" data-testid="schedule-conflicts-empty">
        Конфликтов с расписанием нет.
      </p>
    );
  }
  return (
    <ul className="conflicts-list" data-testid="schedule-conflicts">
      {conflicts.map((conflict) => (
        <li key={`${conflict.taskId}-${conflict.day}`} className="conflicts-item">
          <label className="conflicts-label">
            <input
              type="checkbox"
              data-testid={`conflict-${conflict.taskId}`}
              checked={selected.includes(conflict.taskId)}
              disabled={!conflict.resolvable}
              onChange={() => onToggle(conflict.taskId)}
            />
            <span>
              <strong>{conflict.taskTitle}</strong> — {conflict.employeeName}, {conflict.day}
            </span>
          </label>
          <span className={conflict.resolvable ? 'conflicts-message' : 'conflicts-message is-error'}>
            {conflict.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
