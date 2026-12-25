import { useState } from 'react';
import type { Cycle, DateOnly, Employee, ID, WorkCalendar } from '../../domain/model';
import { baseDay } from '../../domain/calendar';
import type { Utilization } from '../../domain/allocation';
import { selectPlannerBars, selectPlannerData, type PlannerBar } from '../../application/selectors';
import { dayClass } from './TimeHeader';
import { pack, type PackablePeriod } from './layout';
import { TaskBar } from './TaskBar';
import type { Cell } from './coordinates';
import type { Workspace } from '../../domain/model';

export interface PlannerRowPeriod extends PackablePeriod {
  taskId: string;
  cycleId: string;
  employeeId: string;
  bar: PlannerBar;
}

export interface PlannerRowData {
  employee: Employee;
  roleName: string;
  periods: PlannerRowPeriod[];
  lanes: ReturnType<typeof pack>;
  rowByPeriod: Map<string, number>;
}

/** Compact lane geometry matching the approved 1440×900 mockups (row 48, bar 20). */
export const BAR_H = 20;
export const LANE_H = 24;
const ROW_H = 56;
const LANE_GAP = LANE_H - BAR_H;

export interface TeamRowsProps {
  ws: Workspace;
  employees: Employee[];
  calendar: WorkCalendar;
  days: DateOnly[];
  dayWidth: number;
  nameWidth: number;
  today: DateOnly;
  selectedTaskId?: string | null;
  /** Employee highlighted after the transition from the profile (T26, review #23). */
  selectedEmployeeId?: string | null;
  onSelectTask?: (id: string) => void;
  onOpenTask?: (id: string) => void;
  readOnly?: boolean;
  cycleOverrides?: Map<string, Cycle> | null;
  dropPreview?: Cell | null;
  draggingTaskId?: string | null;
  utilizationByEmployee?: Map<ID, Utilization>;
  rangeSelection?: { employeeId: ID; startDay: DateOnly; endDay: DateOnly } | null;
  /** Device setting «Высота строк» (T33, review #38). */
  rowHeight?: number;
  /** Device color overrides of the work types (T33, review #38). */
  workTypeColors?: Record<string, string>;
}

export function buildPlannerRows(args: {
  ws: Workspace;
  employees: Employee[];
  cycleOverrides?: Map<string, Cycle> | null;
}): PlannerRowData[] {
  const { ws, employees, cycleOverrides } = args;
  const data = selectPlannerData(ws);
  const bars = selectPlannerBars(ws, cycleOverrides);
  const byEmployee = new Map<ID, PlannerBar[]>();
  for (const bar of bars) {
    const list = byEmployee.get(bar.employeeId);
    if (list) list.push(bar);
    else byEmployee.set(bar.employeeId, [bar]);
  }
  return employees.map((employee) => {
    const periods: PlannerRowPeriod[] = (byEmployee.get(employee.id) ?? []).map((bar) => ({
      ...bar.period,
      taskId: bar.taskId,
      cycleId: bar.cycleId,
      employeeId: employee.id,
      bar,
    }));
    const lanes = pack(periods);
    const rowByPeriod = new Map(lanes.map((lane) => [lane.periodId, lane.row]));
    return { employee, roleName: data.roleNameById[employee.roleId] ?? '', periods, lanes, rowByPeriod };
  });
}

function formatHours(minutes: number): string {
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} ч`;
}

interface TooltipState {
  text: string;
  x: number;
  y: number;
}

export function TeamRows(props: TeamRowsProps) {
  const {
    ws,
    employees,
    calendar,
    days,
    dayWidth,
    nameWidth,
    today,
    selectedTaskId,
    selectedEmployeeId,
    onSelectTask,
    onOpenTask,
    readOnly,
    cycleOverrides,
    dropPreview,
    draggingTaskId,
    utilizationByEmployee,
    rangeSelection,
    rowHeight: preferredRowHeight,
    workTypeColors,
  } = props;
  const baseRowHeight =
    typeof preferredRowHeight === 'number' && Number.isFinite(preferredRowHeight)
      ? Math.max(36, Math.min(120, preferredRowHeight))
      : ROW_H;
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const rows = buildPlannerRows({ ws, employees, cycleOverrides });
  const dayIndexByDate = new Map(days.map((d, i) => [d, i]));
  const trackWidth = days.length * dayWidth;
  const firstDay = days[0];
  const lastDay = days[days.length - 1];

  const showTooltip = (text: string, rect: DOMRect) => {
    if (!text) return;
    const viewportWidth = typeof window === 'undefined' ? 1440 : window.innerWidth;
    const viewportHeight = typeof window === 'undefined' ? 900 : window.innerHeight;
    setTooltip({
      text,
      x: Math.max(8, Math.min(rect.left, viewportWidth - 380)),
      y: Math.max(8, Math.min(rect.bottom + 6, viewportHeight - 140)),
    });
  };

  return (
    <div className="team-rows" data-testid="team-rows">
      {rows.map((row) => {
        const lanes = row.lanes.reduce((m, l) => Math.max(m, l.row + 1), 0);
        const laneCount = Math.max(1, lanes);
        const blockHeight = laneCount * BAR_H + (laneCount - 1) * LANE_GAP;
        // The row grows beyond the chosen height only when parallel lanes need it.
        const rowHeight = Math.max(baseRowHeight, blockHeight + 4);
        const topOffset = Math.round((rowHeight - blockHeight) / 2);
        const dropIdx = dropPreview && dropPreview.employeeId === row.employee.id ? dayIndexByDate.get(dropPreview.day) : undefined;
        const util = utilizationByEmployee?.get(row.employee.id);
        const overload = util?.overloadMin ?? 0;
        const utilTitle = util
          ? `План ${formatHours(util.allocatedMin)} из ${formatHours(util.availableMin)}${overload > 0 ? ` · перегрузка ${formatHours(overload)}` : ''}`
          : undefined;
        return (
          <div
            key={row.employee.id}
            className={`employee-row${selectedEmployeeId === row.employee.id ? ' is-selected' : ''}`}
            data-testid={`employee-row-${row.employee.id}`}
            data-employee-id={row.employee.id}
            data-selected={selectedEmployeeId === row.employee.id ? 'true' : 'false'}
            data-lanes={laneCount}
            data-row-height={rowHeight}
            style={{ height: rowHeight }}
          >
            <div
              className="employee-name"
              style={{ width: nameWidth }}
              data-testid={`employee-name-${row.employee.id}`}
              data-overload-min={overload}
              title={utilTitle}
            >
              <div className="employee-name-main">{row.employee.fullName}</div>
              <div className="employee-role">{row.roleName}</div>
            </div>
            <div
              className="employee-track"
              style={{ width: trackWidth }}
              data-testid={`employee-track-${row.employee.id}`}
              onDoubleClick={(e) => {
                if (readOnly) return;
                const target = (e.target as HTMLElement).closest('[data-task-id]') as HTMLElement | null;
                if (target?.dataset.taskId) onOpenTask?.(target.dataset.taskId);
              }}
            >
              {days.map((day) => {
                const idx = dayIndexByDate.get(day)!;
                const cls = dayClass(calendar, day, today, row.employee.id);
                const kind = baseDay(calendar, day).kind;
                return (
                  <div
                    key={day}
                    className={cls}
                    style={{ left: idx * dayWidth, width: dayWidth }}
                    data-employee={row.employee.id}
                    data-day={day}
                    data-kind={kind}
                  />
                );
              })}
              {rangeSelection &&
                rangeSelection.employeeId === row.employee.id &&
                (() => {
                  const a = dayIndexByDate.get(
                    rangeSelection.startDay <= rangeSelection.endDay ? rangeSelection.startDay : rangeSelection.endDay,
                  );
                  const b = dayIndexByDate.get(
                    rangeSelection.startDay <= rangeSelection.endDay ? rangeSelection.endDay : rangeSelection.startDay,
                  );
                  if (a === undefined || b === undefined) return null;
                  const left = Math.min(a, b) * dayWidth;
                  const width = (Math.abs(b - a) + 1) * dayWidth;
                  return <div className="range-selection" data-testid="range-selection" style={{ left, width }} />;
                })()}
              {dropIdx !== undefined && (
                <div
                  className="drop-preview"
                  data-testid="drop-preview"
                  style={{ left: dropIdx * dayWidth, width: dayWidth, top: 0, bottom: 0 }}
                />
              )}
              {row.periods.map((p) => {
                if (!days.length || p.end < firstDay || p.start > lastDay) return null;
                const startIdx = dayIndexByDate.get(p.start) ?? (p.start < firstDay ? 0 : -1);
                const endIdx = dayIndexByDate.get(p.end) ?? (p.end > lastDay ? days.length - 1 : -1);
                if (endIdx < 0 || startIdx < 0 || startIdx >= days.length || endIdx < startIdx) return null;
                const clippedStart = Math.max(0, startIdx);
                const clippedEnd = Math.min(days.length - 1, endIdx);
                const width = (clippedEnd - clippedStart + 1) * dayWidth - 2;
                const rowIndex = row.rowByPeriod.get(p.id) ?? 0;
                const bar = p.bar;
                return (
                  <TaskBar
                    key={p.id}
                    task={bar.task}
                    parent={bar.parent}
                    atomic={bar.atomic}
                    workType={bar.workType}
                    cycle={bar.cycle}
                    employeeName={row.employee.fullName}
                    period={bar.period}
                    cycleId={p.cycleId}
                    rowIndex={rowIndex}
                    left={clippedStart * dayWidth + 1}
                    width={width}
                    top={topOffset + rowIndex * LANE_H}
                    height={BAR_H}
                    barHeight={BAR_H}
                    workTypeColor={bar.workType ? workTypeColors?.[bar.workType.id] : undefined}
                    selected={selectedTaskId === p.taskId}
                    readOnly={readOnly}
                    clippedLeft={p.start < firstDay}
                    clippedRight={p.end > lastDay}
                    dragging={draggingTaskId === p.taskId}
                    onSelect={() => onSelectTask?.(p.taskId)}
                    onOpen={() => onOpenTask?.(p.taskId)}
                    onHoverStart={showTooltip}
                    onHoverEnd={() => setTooltip(null)}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
      {tooltip && (
        <div className="bar-tooltip" role="tooltip" data-testid="bar-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
          {tooltip.text}
        </div>
      )}
    </div>
  );
}

export { statusColorVars, barLabel, barTooltip } from './TaskBar';
