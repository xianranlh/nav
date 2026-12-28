/* Shared Eisenhower matrix projection. The original todo/calendar records remain the source of truth. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PriorityMatrix = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const QUADRANTS = [
    { id: "q1", important: true, urgent: true, name: "重要且紧急", action: "立即处理", empty: "没有需要立即处理的事" },
    { id: "q2", important: true, urgent: false, name: "重要不紧急", action: "计划安排", empty: "给长期目标留一点时间" },
    { id: "q3", important: false, urgent: true, name: "紧急不重要", action: "尽快处理 / 委托", empty: "没有需要尽快处理的琐事" },
    { id: "q4", important: false, urgent: false, name: "不重要不紧急", action: "有空再做", empty: "随手记下想做的小事" },
  ];

  function dateKey(value) {
    const d = new Date(value);
    if (!Number.isFinite(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function classify(record, dueDate, now = Date.now()) {
    const important = typeof record.important === "boolean" ? record.important : !!record.flagged || Number(record.priority) >= 2;
    const urgent = typeof record.urgent === "boolean" ? record.urgent : !!dueDate && dueDate <= dateKey(now);
    return { important, urgent, quadrant: important ? (urgent ? "q1" : "q2") : (urgent ? "q3" : "q4") };
  }

  function collect({ todos = [], lists = [], tasks = [], calUtils, now = Date.now() } = {}) {
    const today = dateKey(now);
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    const linked = new Set();
    const entries = [];
    for (const item of todos) {
      // Even a completed reminder owns its calendar copy; stale copies must not reappear.
      if (item.calTaskId) linked.add(item.calTaskId);
      linked.add("task-from-todo-" + item.id);
      if (item.done) continue;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate || "") ? item.dueDate : "";
      const ts = date ? new Date(date + "T" + (item.dueTime || "23:59")).getTime() : Infinity;
      entries.push({
        key: "todo:" + item.id, source: "todo", id: item.id,
        title: item.text || "未命名提醒", notes: item.notes || "", tags: item.tags || [],
        listName: lists.find((list) => list.id === item.listId)?.name || "提醒事项",
        date, time: item.dueTime || "", ts, repeat: false,
        overdue: !!date && (date < today || (date === today && !!item.dueTime && ts < now)),
        priority: Number(item.priority) || 0, createdAt: item.createdAt || 0,
        ...classify(item, date, now),
      });
    }
    for (const task of tasks) {
      if (linked.has(task.id) || !Number.isFinite(task.startAt)) continue;
      const repeat = !!task.repeat && task.repeat.type !== "none";
      if (!repeat && (task.done || calUtils?.isExcepted(task, task.startAt))) continue;
      const ts = repeat ? calUtils?.nextOccurrence(task, midnight.getTime()) : task.startAt;
      if (ts == null || !Number.isFinite(ts)) continue;
      const d = new Date(ts), date = dateKey(ts);
      entries.push({
        key: "calendar:" + task.id, source: "calendar", id: task.id,
        title: task.title || "未命名日程", notes: task.desc || "", tags: task.tags || [], listName: "日历",
        date, time: task.allDay ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
        ts, repeat, overdue: task.allDay ? date < today : ts < now,
        priority: Number(task.priority) || 0, createdAt: task.createdAt || 0,
        ...classify(task, date, now),
      });
    }
    return entries.sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
      return b.priority - a.priority || a.createdAt - b.createdAt || a.title.localeCompare(b.title, "zh-CN");
    });
  }

  function filter(entries, { source = "all", query = "" } = {}) {
    const needle = query.trim().toLocaleLowerCase();
    return entries.filter((entry) => (source === "all" || entry.source === source) &&
      (!needle || [entry.title, entry.notes, entry.listName, ...entry.tags].join(" ").toLocaleLowerCase().includes(needle)));
  }

  function patchFor(quadrant) {
    const q = QUADRANTS.find((item) => item.id === quadrant);
    return q ? { important: q.important, urgent: q.urgent } : null;
  }

  function parseChoice(value) { return value === "true" ? true : value === "false" ? false : null; }
  function choiceValue(value) { return typeof value === "boolean" ? String(value) : "auto"; }

  return { QUADRANTS, dateKey, classify, collect, filter, patchFor, parseChoice, choiceValue };
});
