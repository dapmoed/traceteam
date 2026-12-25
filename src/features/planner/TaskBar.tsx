import type { Atomic, AtomicStatus, Cycle, Period, Task, WorkType } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';

const STATUS_LABEL: Record<AtomicStatus, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

function parseHex(color: string): [number, number, number] | null {
  const value = color.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(value)) {
    return [parseInt(value[0] + value[0], 16), parseInt(value[1] + value[1], 16), parseInt(value[2] + value[2], 16)];
  }
  if (/^[0-9a-fA-F]{6}$/.test(value)) {
    return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
  }
  return null;
}

function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const PALETTE_FG: Record<string, string> = {
  '#f59799': '#431223',
  '#66c58b': '#082e1b',
  '#edca5a': '#392b06',
  '#356ab3': '#ffffff',
  '#98a6b6': '#111c29',
};

/** Readable foreground for a directory work type colour (palette tokens for seed colours). */
export function foregroundFor(bg: string): string {
  const palette = PALETTE_FG[bg.trim().toLowerCase()];
  if (palette) return palette;
  const rgb = parseHex(bg);
  if (!rgb) return '#FFFFFF';
  return relativeLuminance(rgb) > 0.32 ? '#111C29' : '#FFFFFF';
}

/**
 * Bar colours by status/topic (themes.md):
 * closed is purple and paused is dark orange regardless of the work type;
 * open is grey; active work uses its directory work type colour.
 */
export function statusColorVars(
  atomic: Atomic | undefined,
  workType: WorkType | undefined,
  workTypeColorOverride?: string,
): { bg: string; fg: string } {
  if (!atomic) return { bg: 'var(--status-open-bg)', fg: 'var(--status-open-fg)' };
  if (atomic.status === 'closed') return { bg: 'var(--status-closed-bg)', fg: 'var(--status-closed-fg)' };
  if (atomic.status === 'paused') return { bg: 'var(--status-paused-bg)', fg: 'var(--status-paused-fg)' };
  if (atomic.status === 'open') return { bg: 'var(--status-open-bg)', fg: 'var(--status-open-fg)' };
  const color = workTypeColorOverride ?? workType?.color;
  if (color) return { bg: color, fg: foregroundFor(color) };
  return { bg: 'var(--status-open-bg)', fg: 'var(--status-open-fg)' };
}

export function displayKey(task: Task | undefined, parent: Task | undefined): string | null {
  if (!task) return null;
  if (task.jiraKey) return task.jiraKey;
  if (task.parentId && parent?.jiraKey) return parent.jiraKey;
  return null;
}

/** Label by available width: own key and title, then key, then number, then colour only. */
export function barLabel(task: Task | undefined, parent: Task | undefined, width: number): string {
  if (!task) return '';
  const key = displayKey(task, parent);
  if (!key) {
    if (width < 24) return '';
    return task.title;
  }
  const number = key.split('-').pop() ?? key;
  if (width >= 128) return `${key} ${task.title}`;
  if (width >= 56) return key;
  if (width >= 24) return number;
  return '';
}

function formatMinutes(minutes: number): string {
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} ч`;
}

export interface BarTooltipInput {
  task: Task | undefined;
  parent: Task | undefined;
  atomic: Atomic | undefined;
  workType: WorkType | undefined;
  cycle: Cycle | undefined;
  period: Period;
  employeeName?: string;
}

/**
 * Hover/focus tooltip: full own key (parent key only for display when the child
 * has none), parent description and brief child work details.
 */
export function barTooltip({ task, parent, atomic, workType, cycle, period, employeeName }: BarTooltipInput): string {
  if (!task) return '';
  const lines: string[] = [];
  const key = displayKey(task, parent);
  lines.push(key ? `${key} ${task.title}` : task.title);
  if (parent) {
    lines.push(`Родитель: ${parent.jiraKey ? `${parent.jiraKey} ` : ''}${parent.title}`);
    if (parent.description) lines.push(`Описание родителя: ${parent.description}`);
  } else if (task.description) {
    lines.push(`Описание: ${task.description}`);
  }
  const details: string[] = [];
  if (workType?.name) details.push(`Тип работы: ${workType.name}`);
  if (atomic) details.push(`Статус: ${STATUS_LABEL[atomic.status]}`);
  if (cycle) details.push(`Оценка: ${cycle.estimateMin === null ? 'не задана' : formatMinutes(cycle.estimateMin)}`);
  if (cycle?.requestedDays !== null && cycle?.requestedDays !== undefined) {
    details.push(`Длительность: ${cycle.requestedDays} дн.`);
  }
  if (employeeName) details.push(`Исполнитель: ${employeeName}`);
  details.push(`Период: ${formatRu(period.start)}–${formatRu(period.end)} (${period.workDays} раб. дн.)`);
  lines.push(details.join(' · '));
  return lines.join('\n');
}

export interface TaskBarProps {
  task: Task | undefined;
  parent: Task | undefined;
  atomic: Atomic | undefined;
  workType: WorkType | undefined;
  cycle?: Cycle;
  employeeName?: string;
  period: Period;
  cycleId: string;
  rowIndex: number;
  workTypeColor?: string;
  left: number;
  width: number;
  top: number;
  height: number;
  barHeight: number;
  selected: boolean;
  readOnly?: boolean;
  clippedLeft: boolean;
  clippedRight: boolean;
  dragging?: boolean;
  onSelect?: () => void;
  onOpen?: () => void;
  onHoverStart?: (text: string, rect: DOMRect) => void;
  onHoverEnd?: () => void;
}

export function TaskBar(props: TaskBarProps) {
  const {
    task,
    parent,
    atomic,
    workType,
    cycle,
    employeeName,
    period,
    cycleId,
    rowIndex,
    workTypeColor,
    left,
    width,
    top,
    barHeight,
    selected,
    readOnly,
    clippedLeft,
    clippedRight,
    dragging,
    onSelect,
    onOpen,
    onHoverStart,
    onHoverEnd,
  } = props;
  const colors = statusColorVars(atomic, workType, workTypeColor);
  const label = barLabel(task, parent, width);
  const tooltip = barTooltip({ task, parent, atomic, workType, cycle, period, employeeName });
  return (
    <div
      className={`task-bar${selected ? ' selected' : ''}${clippedLeft ? ' clipped-left' : ''}${clippedRight ? ' clipped-right' : ''}${dragging ? ' dragging' : ''}${atomic?.status === 'closed' ? ' task-bar-closed' : ''}`}
      data-testid={`bar-${period.id}`}
      data-task-id={task?.id}
      data-task-key={task?.jiraKey ?? ''}
      data-cycle-id={cycleId}
      data-period-id={period.id}
      data-row={rowIndex}
      data-start={period.start}
      data-end={period.end}
      data-status={atomic?.status ?? ''}
      style={{
        left,
        width: Math.max(2, width),
        top,
        height: barHeight,
        background: colors.bg,
        color: colors.fg,
      }}
      role="button"
      tabIndex={readOnly ? -1 : 0}
      aria-label={task ? `${task.jiraKey ? task.jiraKey + ' ' : ''}${task.title}` : undefined}
      title={tooltip || undefined}
      onClick={() => onSelect?.()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!readOnly) onOpen?.();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !readOnly) onOpen?.();
      }}
      onMouseEnter={(e) => onHoverStart?.(tooltip, e.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => onHoverEnd?.()}
      onFocus={(e) => onHoverStart?.(tooltip, e.currentTarget.getBoundingClientRect())}
      onBlur={() => onHoverEnd?.()}
    >
      {label}
    </div>
  );
}
