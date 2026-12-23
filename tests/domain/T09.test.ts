import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import {
  assignablePeople,
  employeeById,
  findEmployeesByFullName,
  isEmployeeAssignable,
  roleById,
  validateEmployeeName,
} from '../../src/domain/directory';
import { cloneWs } from '../../src/domain/model';
import type { Employee, Workspace } from '../../src/domain/model';

function archivedCopy(ws: Workspace, fullName: string, id: string): Employee {
  const emp = ws.employees[0];
  return { ...emp, id, fullName, archivedAt: null };
}

describe('T09 directory domain', () => {
  it('T09 demo seed contains approved roles, work types and absence types', () => {
    const ws = makeDemo(42, '2026-12-09');
    expect(ws.roles).toHaveLength(4);
    const roleNames = ws.roles.map((r) => r.name);
    expect(roleNames.some((n) => /тимлид/i.test(n))).toBe(true);
    expect(roleNames.some((n) => /аналитик/i.test(n))).toBe(true);
    expect(roleNames.some((n) => /разработчик/i.test(n))).toBe(true);
    expect(roleNames.some((n) => /qa/i.test(n))).toBe(true);
    expect(ws.workTypes).toHaveLength(5);
    const wtNames = ws.workTypes.map((w) => w.name.toLowerCase());
    expect(wtNames.some((n) => n.includes('аналитика'))).toBe(true);
    expect(wtNames.some((n) => n.includes('разработка'))).toBe(true);
    expect(wtNames.some((n) => n.includes('тестирование'))).toBe(true);
    expect(wtNames.some((n) => n.includes('ревью'))).toBe(true);
    expect(wtNames.some((n) => n.includes('прочее'))).toBe(true);
    expect(ws.absenceTypes).toHaveLength(5);
    const byCode = new Map(ws.absenceTypes.map((a) => [a.code, a]));
    expect(byCode.get('vacation')?.unavailable).toBe(true);
    expect(byCode.get('sick_leave')?.unavailable).toBe(true);
    expect(byCode.get('day_off')?.unavailable).toBe(true);
    expect(byCode.get('trip')?.unavailable).toBe(true);
    expect(byCode.get('other')?.unavailable).toBe(false);
  });

  it('T09 assignablePeople excludes archived employees while history stays readable', () => {
    const ws = cloneWs(makeDemo(42, '2026-12-09'));
    const archived = ws.employees[2];
    const assignedCycles = ws.cycles.filter((c) => c.employeeId === archived.id);
    expect(assignedCycles.length).toBeGreaterThan(0);
    archived.archivedAt = '2026-12-10T10:00:00Z';
    expect(assignablePeople(ws)).toHaveLength(9);
    expect(assignablePeople(ws).some((e) => e.id === archived.id)).toBe(false);
    expect(employeeById(ws, archived.id)?.fullName).toBe(archived.fullName);
    expect(isEmployeeAssignable(employeeById(ws, archived.id))).toBe(false);
    expect(isEmployeeAssignable(employeeById(ws, ws.employees[0].id))).toBe(true);
    // previous assignments still point to the archived employee
    expect(ws.cycles.filter((c) => c.employeeId === archived.id)).toHaveLength(assignedCycles.length);
  });

  it('T09 two namesakes resolve by full name and empty names are rejected', () => {
    const ws = cloneWs(makeDemo(42, '2026-12-09'));
    ws.employees.push(archivedCopy(ws, 'Иванов Илья', 'emp-twin'));
    ws.employees[0].fullName = 'Иванов Илья';
    const found = findEmployeesByFullName(ws, 'иванов илья');
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(new Set(found.map((e) => e.id)).size).toBe(found.length);
    expect(validateEmployeeName('')).toBeTruthy();
    expect(validateEmployeeName('   ')).toBeTruthy();
    expect(validateEmployeeName('Петров Сергей')).toBeNull();
    expect(validateEmployeeName('х'.repeat(201))).toBeTruthy();
  });

  it('T09 renaming a role keeps its ID and employee references', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const role = store.getWorkspace().roles.find((r) => r.name.includes('Разработчик')) ?? store.getWorkspace().roles[2];
    const beforeEmployees = store.getWorkspace().employees.filter((e) => e.roleId === role.id).map((e) => e.id);
    expect(beforeEmployees.length).toBeGreaterThan(0);
    const res = await store.dispatch({ type: 'setField', entity: 'role', id: role.id, field: 'name', value: 'Ведущий разработчик' });
    expect(res.ok).toBe(true);
    const ws = store.getWorkspace();
    const renamed = roleById(ws, role.id);
    expect(renamed?.name).toBe('Ведущий разработчик');
    expect(renamed?.id).toBe(role.id);
    expect(ws.employees.filter((e) => e.roleId === role.id).map((e) => e.id)).toEqual(beforeEmployees);
    // creating an employee with the renamed role uses the same stable ID
    const created = await store.dispatch({
      type: 'createEmployee',
      fullName: 'Иванов Иван',
      roleId: role.id,
      color: '#356AB3',
    });
    expect(created.ok).toBe(true);
    const added = store.getWorkspace().employees.find((e) => e.fullName === 'Иванов Иван')!;
    expect(added.roleId).toBe(role.id);
    expect(roleById(store.getWorkspace(), added.roleId)?.name).toBe('Ведущий разработчик');
  });

  it('T09 archived employee cannot receive new work', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const emp = store.getWorkspace().employees.find((e) => !e.archivedAt)!;
    const arch = await store.dispatch({
      type: 'setField',
      entity: 'employee',
      id: emp.id,
      field: 'archivedAt',
      value: '2026-12-10T10:00:00Z',
    });
    expect(arch.ok).toBe(true);
    expect(assignablePeople(store.getWorkspace()).some((e) => e.id === emp.id)).toBe(false);
    const res = await store.dispatch({
      type: 'createAtomic',
      input: { title: 'Новая работа', employeeId: emp.id },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.field).toBe('employeeId');
      expect(res.error.message).toMatch(/архив/i);
    }
  });

  it('T09 directory colors and names are editable with validation', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const wt = store.getWorkspace().workTypes[0];
    const rename = await store.dispatch({ type: 'setField', entity: 'workType', id: wt.id, field: 'name', value: 'Аналитика и требования' });
    expect(rename.ok).toBe(true);
    expect(store.getWorkspace().workTypes.find((w) => w.id === wt.id)?.name).toBe('Аналитика и требования');
    const badColor = await store.dispatch({ type: 'setField', entity: 'workType', id: wt.id, field: 'color', value: 'green' });
    expect(badColor.ok).toBe(false);
    const goodColor = await store.dispatch({ type: 'setField', entity: 'workType', id: wt.id, field: 'color', value: '#F59799' });
    expect(goodColor.ok).toBe(true);
    expect(store.getWorkspace().workTypes.find((w) => w.id === wt.id)?.color).toBe('#F59799');
    const at = store.getWorkspace().absenceTypes.find((a) => a.code === 'other')!;
    const toggle = await store.dispatch({ type: 'setField', entity: 'absenceType', id: at.id, field: 'unavailable', value: true });
    expect(toggle.ok).toBe(true);
    expect(store.getWorkspace().absenceTypes.find((a) => a.id === at.id)?.unavailable).toBe(true);
  });
});
