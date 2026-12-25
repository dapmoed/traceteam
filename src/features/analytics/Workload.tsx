/** Load of the team by hours and by duration (T31). */
import type { Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { hours } from '../../application/analytics';
import type { AnalyticsView } from '../../application/analytics';
import { percentText } from '../../domain/capacityReport';

export interface WorkloadProps {
  ws: Workspace;
  view: AnalyticsView;
}

export function Workload({ ws, view }: WorkloadProps) {
  const loads = [...view.report.utilization].sort((a, b) => {
    const diff = (b.minutesPercent ?? 0) - (a.minutesPercent ?? 0);
    if (diff !== 0) return diff;
    return b.allocatedMin - a.allocatedMin;
  });
  const nameOf = (employeeId: string) =>
    ws.employees.find((e) => e.id === employeeId)?.fullName ?? employeeId;

  return (
    <div className="an-workload" data-testid="analytics-workload">
      <h3>
        Загрузка по часам{' '}
        <span className="muted" data-testid="workload-count">
          {loads.length} сотрудников, выше нормы {view.load.aboveNorm}
        </span>
      </h3>
      <ul className="an-workload-list" data-testid="workload-list">
        {loads.map((load) => (
          <li
            key={load.employeeId}
            className="an-workload-row"
            data-testid={`workload-row-${load.employeeId}`}
            data-employee={nameOf(load.employeeId)}
          >
            <span className="an-workload-name">{nameOf(load.employeeId)}</span>
            <span className="an-workload-bar">
              <span
                className={`an-workload-fill${(load.minutesPercent ?? 0) > 100 ? ' is-overload' : ''}`}
                style={{ width: `${Math.min(100, load.minutesPercent ?? 0)}%` }}
              />
            </span>
            <span
              className={`an-workload-percent${(load.minutesPercent ?? 0) > 100 ? ' is-overload' : ''}`}
              data-testid={`workload-percent-${load.employeeId}`}
            >
              {percentText(load.minutesPercent)}
            </span>
            <span className="an-workload-hours" data-testid={`workload-hours-${load.employeeId}`}>
              {hours(load.allocatedMin)} ч
            </span>
            <span className="an-workload-peak muted" data-testid={`workload-peak-${load.employeeId}`}>
              {load.peak ? `пик ${hours(load.peak.minutes)} ч · ${formatRu(load.peak.day)}` : '—'}
            </span>
          </li>
        ))}
      </ul>
      <div className="an-workload-total">
        <span>По трудозатратам</span>
        <span data-testid="workload-total-hours">
          {hours(view.load.minutes)} из {hours(view.load.availableMin)} ч ·{' '}
          {percentText(view.load.percent)}
        </span>
        <span>По длительности</span>
        <span data-testid="workload-total-days">
          {view.load.days} из {view.load.availableDays} дн. · {percentText(view.load.dayPercent)}
        </span>
      </div>
    </div>
  );
}
