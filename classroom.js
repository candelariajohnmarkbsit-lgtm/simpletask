/* Google Classroom import. Read-only: it never changes anything in Classroom. */
(function (root) {
  'use strict';
  var API = 'https://classroom.googleapis.com/v1/';
  var SCOPES = 'https://www.googleapis.com/auth/classroom.courses.readonly ' +
    'https://www.googleapis.com/auth/classroom.coursework.me.readonly';
  var PAST_DAYS = 14; // older unfinished work is not imported

  async function getAll(token, path, field) {
    var out = [], page = '';
    do {
      var url = API + path + (path.indexOf('?') === -1 ? '?' : '&') + 'pageSize=100' +
        (page ? '&pageToken=' + encodeURIComponent(page) : '');
      var res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
      if (!res.ok) {
        var err = new Error('Classroom request failed (' + res.status + ')');
        err.status = res.status;
        throw err;
      }
      var body = await res.json();
      out = out.concat(body[field] || []);
      page = body.nextPageToken || '';
    } while (page);
    return out;
  }

  // Classroom gives the deadline in UTC. With no time set, use 11:59 PM local.
  function dueIso(work) {
    var d = work.dueDate, t = work.dueTime;
    if (!d) return null;
    var date = t
      ? new Date(Date.UTC(d.year, d.month - 1, d.day, t.hours || 0, t.minutes || 0))
      : new Date(d.year, d.month - 1, d.day, 23, 59);
    return date.toISOString();
  }

  async function fetchAssignments(token) {
    var courses = await getAll(token, 'courses?studentId=me&courseStates=ACTIVE', 'courses');
    var items = [], noDeadline = 0, failed = 0;
    for (var i = 0; i < courses.length; i++) {
      var c = courses[i];
      try {
        var work = await getAll(token, 'courses/' + c.id + '/courseWork', 'courseWork');
        var subs = await getAll(token, 'courses/' + c.id + '/courseWork/-/studentSubmissions?userId=me', 'studentSubmissions');
        var done = {};
        subs.forEach(function (s) { done[s.courseWorkId] = s.state === 'TURNED_IN' || s.state === 'RETURNED'; });
        work.forEach(function (w) {
          var due = dueIso(w);
          if (!due) { noDeadline++; return; }
          items.push({
            external_id: c.id + ':' + w.id,
            title: String(w.title || 'Classroom assignment').slice(0, 200),
            description: (c.name + (w.description ? '\n' + w.description : '')).slice(0, 1000),
            due_date: due,
            done: !!done[w.id]
          });
        });
      } catch (e) {
        if (e.status === 401) throw e;
        failed++;
        if (failed === courses.length) throw e;
      }
    }
    return { items: items, noDeadline: noDeadline, failed: failed };
  }

  // Compares Classroom with what is already saved. Never overwrites priority,
  // category or time estimate, and never un-completes a task.
  function plan(items, saved, dismissed, nowMs) {
    var byId = {}, inserts = [], updates = [];
    saved.forEach(function (t) { byId[t.external_id] = t; });
    items.forEach(function (a) {
      var old = byId[a.external_id];
      var dueMs = new Date(a.due_date).getTime();
      if (!old) {
        if (dismissed.indexOf(a.external_id) !== -1) return;
        if (dueMs < nowMs && (a.done || dueMs < nowMs - PAST_DAYS * 86400000)) return;
        inserts.push({
          source: 'classroom', external_id: a.external_id, title: a.title, description: a.description,
          due_date: a.due_date, is_completed: a.done, classroom_done: a.done,
          priority: 'Medium', category: 'Assignment', remind_from: new Date(nowMs).toISOString()
        });
        return;
      }
      var patch = {};
      if (old.title !== a.title) patch.title = a.title;
      if ((old.description || '') !== a.description) patch.description = a.description;
      if (new Date(old.due_date).getTime() !== dueMs) {
        patch.due_date = a.due_date;
        patch.reminded = false;
        patch.reminder_steps = [];
        patch.remind_from = new Date(nowMs).toISOString();
      }
      // only react when Classroom itself changes, so the student's Undo sticks
      if (a.done !== !!old.classroom_done) {
        patch.classroom_done = a.done;
        if (a.done) patch.is_completed = true;
      }
      if (Object.keys(patch).length) updates.push({ id: old.id, patch: patch });
    });
    return { inserts: inserts, updates: updates };
  }

  var api = { SCOPES: SCOPES, fetchAssignments: fetchAssignments, plan: plan, dueIso: dueIso };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SimpleClassroom = api;
})(this);
