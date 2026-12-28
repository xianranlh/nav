const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const Matrix = require("../js/priority-matrix.js");

const now = new Date(2026, 9, 23, 12).getTime();
const today = "2026-10-23";

function stores(seed = {}) {
  const saved = new Map(Object.entries(seed));
  const sandbox = {
    Date, console,
    localStorage: { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value) },
    CustomEvent: class { constructor(type) { this.type = type; } },
    dispatchEvent() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ["calendar", "todo"]) vm.runInContext(fs.readFileSync(`js/${file}.js`, "utf8"), sandbox);
  sandbox.Todo.load();
  return { ...sandbox, saved };
}

test("legacy priority and flags classify all four quadrants without changing source records", () => {
  const todos = [
    { id: "1", text: "紧急方案", priority: 3, dueDate: today },
    { id: "2", text: "长期目标", priority: 2, dueDate: "2026-11-01" },
    { id: "3", text: "缴费", priority: 1, dueDate: "2026-10-22" },
    { id: "4", text: "随手记" },
    { id: "5", text: "标记目标", flagged: true },
  ];
  const before = JSON.stringify(todos);
  const entries = Matrix.collect({ todos, now });
  assert.deepEqual(Object.fromEntries(entries.map(e => [e.id, e.quadrant])), { 1: "q1", 2: "q2", 3: "q3", 4: "q4", 5: "q2" });
  assert.equal(JSON.stringify(todos), before);
  assert.equal(entries.find(e => e.id === "3").overdue, true);
});

test("manual false overrides inferred importance and urgency; auto follows the local date boundary", () => {
  const record = { flagged: true, priority: 3, important: false, urgent: false };
  assert.equal(Matrix.classify(record, "2026-10-01", now).quadrant, "q4");
  assert.equal(Matrix.classify({ urgent: true }, "", now).quadrant, "q3");
  assert.equal(Matrix.classify({}, "2026-10-24", new Date(2026, 9, 23, 23, 59).getTime()).urgent, false);
  assert.equal(Matrix.classify({}, "2026-10-24", new Date(2026, 9, 24, 0, 0).getTime()).urgent, true);
  assert.deepEqual(Matrix.patchFor("q2"), { important: true, urgent: false });
  assert.equal(Matrix.patchFor("invalid"), null);
});

test("completed reminders and their calendar copies are excluded, while independent events remain", () => {
  const todos = [
    { id: "linked", text: "已同步", calTaskId: "copy" },
    { id: "done", text: "已完成", done: true },
  ];
  const tasks = [
    { id: "copy", title: "副本", startAt: now },
    { id: "task-from-todo-done", title: "旧副本", startAt: now },
    { id: "event", title: "会议", startAt: now, important: true },
    { id: "finished", title: "已结束", startAt: now, done: true },
    { id: "invalid", title: "损坏日期", startAt: null },
  ];
  const entries = Matrix.collect({ todos, tasks, now });
  assert.deepEqual(entries.map(e => e.key).sort(), ["calendar:event", "todo:linked"]);
  assert.equal(entries.find(e => e.source === "calendar").quadrant, "q1");
});

test("repeating events keep today's unfinished occurrence and advance only after completing it", () => {
  const { Cal, CalUtils } = stores();
  const task = Cal.create({ title: "每日阅读", startAt: new Date(2026, 9, 22, 9).getTime(), repeat: { type: "daily", interval: 1 }, important: true });
  const first = Matrix.collect({ tasks: Cal.data.tasks, calUtils: CalUtils, now })[0];
  assert.equal(first.ts, new Date(2026, 9, 23, 9).getTime());
  assert.equal(first.quadrant, "q1");
  assert.equal(first.overdue, true);
  CalUtils.markDone(task, first.ts);
  const second = Matrix.collect({ tasks: Cal.data.tasks, calUtils: CalUtils, now })[0];
  assert.equal(second.ts, new Date(2026, 9, 24, 9).getTime());
  assert.equal(second.quadrant, "q2");
  assert.equal(task.done, false);
  assert.equal(task.doneDates.length, 1);
  CalUtils.undoDone(task, first.ts);
  assert.equal(Matrix.collect({ tasks: Cal.data.tasks, calUtils: CalUtils, now })[0].ts, first.ts);
});

test("skipped, exhausted and completed calendar occurrences do not create phantom rows", () => {
  const { Cal, CalUtils } = stores();
  const ts = new Date(2026, 9, 22, 9).getTime();
  Cal.create({ title: "已结束重复", startAt: ts, repeat: { type: "daily", count: 1 } });
  Cal.create({ title: "截止昨天", startAt: ts, repeat: { type: "daily", until: ts } });
  Cal.create({ title: "已跳过", startAt: now, exceptions: [now] });
  assert.equal(Matrix.collect({ tasks: Cal.data.tasks, calUtils: CalUtils, now }).length, 0);
});

test("search covers notes, tags and list names, respects source filters, and keeps overdue work first", () => {
  const entries = Matrix.collect({ now, lists: [{ id: "work", name: "开发" }], todos: [
    { id: "none", text: "随手记", notes: "Release Checklist" },
    { id: "future", text: "检查", dueDate: "2026-10-30", tags: ["release"] },
    { id: "past", text: "回顾", dueDate: "2026-10-20", listId: "work" },
  ], tasks: [{ id: "event", title: "Release Meeting", startAt: now }] });
  assert.equal(entries[0].id, "past");
  assert.equal(entries.at(-1).id, "none");
  assert.equal(Matrix.filter(entries, { query: " RELEASE ", source: "todo" }).length, 2);
  assert.equal(Matrix.filter(entries, { query: "开发" })[0].id, "past");
  assert.equal(Matrix.filter(entries, { query: "release", source: "calendar" })[0].id, "event");
  assert.equal(Matrix.filter(entries, { query: "没有这个" }).length, 0);
});

test("classification survives save/load and the todo-calendar link shares edits and completion", () => {
  const { Todo, Cal, CalUtils, saved } = stores();
  const item = Todo.addItem({ text: "审阅方案", dueDate: today, syncToCal: true, ...Matrix.patchFor("q2") });
  const task = Cal.get(item.calTaskId);
  assert.equal(task.important, true);
  assert.equal(task.urgent, false);
  Cal.update(task.id, Matrix.patchFor("q3"));
  assert.equal(item.important, false);
  assert.equal(item.urgent, true);
  Todo.load();
  assert.equal(Todo.data.items[0].urgent, true);
  assert.equal(JSON.parse(saved.get("sakura_nav_todos_v2")).items[0].important, false);
  CalUtils.markDone(task, task.startAt);
  assert.equal(Todo.data.items[0].done, true);
  assert.equal(Matrix.collect({ todos: Todo.data.items, tasks: Cal.data.tasks, calUtils: CalUtils, now }).length, 0);
  CalUtils.undoDone(task, task.startAt);
  assert.equal(Todo.data.items[0].done, false);
  assert.equal(Matrix.collect({ todos: Todo.data.items, tasks: Cal.data.tasks, calUtils: CalUtils, now }).length, 1);
  Todo.update(item.id, { important: null, urgent: null, priority: 3 });
  assert.equal(Matrix.collect({ todos: Todo.data.items, tasks: Cal.data.tasks, calUtils: CalUtils, now })[0].quadrant, "q1");
});

test("existing reminders migrate without losing data or pinning inferred classification", () => {
  const seed = { lists: [{ id: "work", name: "工作" }], activeListId: "tag:学习", items: [{ id: "old", text: "旧备忘", notes: "保留备注", priority: 3, flagged: true, dueDate: today }] };
  const { Todo } = stores({ sakura_nav_todos_v2: JSON.stringify(seed) });
  const item = Todo.data.items[0];
  assert.equal(item.important, null);
  assert.equal(item.urgent, null);
  assert.equal(item.notes, "保留备注");
  assert.equal(Matrix.classify(item, today, now).quadrant, "q1");
  const added = Todo.addItem({ text: "象限新事项", ...Matrix.patchFor("q4") });
  assert.equal(added.listId, "work");
});
