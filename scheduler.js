(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Scheduler = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function cloneProcesses(processes) {
    return processes.map((p, i) => ({ id: p.id || `P${i + 1}`, arrival: Number(p.arrival), burst: Number(p.burst), remaining: Number(p.burst), completion: null, firstStart: null }));
  }

  function addSegment(segments, id, start, end, queue) {
    if (end <= start) return;
    const last = segments[segments.length - 1];
    if (last && last.id === id && last.end === start && last.queue === queue) last.end = end;
    else segments.push({ id, start, end, queue });
  }

  function metrics(ps) {
    return ps.map(p => ({ id: p.id, arrival: p.arrival, burst: p.burst, completion: p.completion, turnaround: p.completion - p.arrival, response: p.firstStart - p.arrival }));
  }

  function finish(ps, segments, options) {
    return { processes: metrics(ps), segments, averages: {
      turnaround: ps.reduce((a, p) => a + p.completion - p.arrival, 0) / ps.length,
      response: ps.reduce((a, p) => a + p.firstStart - p.arrival, 0) / ps.length
    }, steps: buildSteps(segments) };
  }

  function buildSteps(segments) {
    return segments.filter(s => s.id !== 'CS').map(s => `At time ${s.start}: ${s.id} starts/runs${s.queue ? ` at ${s.queue}` : ''} until ${s.end}.`);
  }

  function ready(ps, time, done) { return ps.filter(p => !done.has(p.id) && p.arrival <= time && p.remaining > 0); }
  function contextSwitch(segments, time, from, to, delay) {
    if (delay > 0 && from && from !== to) { addSegment(segments, 'CS', time, time + delay); return time + delay; }
    return time;
  }

  function nonPreemptive(processes, algorithm, delay) {
    const ps = cloneProcesses(processes), segments = [], done = new Set(); let time = 0, from = null;
    while (done.size < ps.length) {
      const available = ready(ps, time, done);
      if (!available.length) { time = Math.min(...ps.filter(p => !done.has(p.id)).map(p => p.arrival)); continue; }
      available.sort((a, b) => algorithm === 'SJF' ? a.burst - b.burst || a.arrival - b.arrival : a.arrival - b.arrival || a.id.localeCompare(b.id));
      let p = available[0];
      const switched = from && from !== p.id;
      if (switched) { time = contextSwitch(segments, time, from, p.id, delay); const again = ready(ps, time, done); again.sort((a, b) => algorithm === 'SJF' ? a.burst - b.burst || a.arrival - b.arrival : a.arrival - b.arrival || a.id.localeCompare(b.id)); p = again[0]; }
      if (p.firstStart === null) p.firstStart = time;
      addSegment(segments, p.id, time, time + p.remaining); time += p.remaining; p.remaining = 0; p.completion = time; done.add(p.id); from = p.id;
    }
    return finish(ps, segments);
  }

  function srtf(processes, delay) {
    const ps = cloneProcesses(processes), segments = []; let time = 0, from = null, complete = 0;
    while (complete < ps.length) {
      let candidates = ps.filter(p => p.arrival <= time && p.remaining > 0).sort((a, b) => a.remaining - b.remaining || a.arrival - b.arrival || a.id.localeCompare(b.id));
      if (!candidates.length) { time = Math.min(...ps.filter(p => p.remaining > 0).map(p => p.arrival)); continue; }
      let p = candidates[0];
      if (from && from !== p.id && delay > 0) { addSegment(segments, 'CS', time, time + delay); time += delay; candidates = ps.filter(x => x.arrival <= time && x.remaining > 0).sort((a, b) => a.remaining - b.remaining || a.arrival - b.arrival || a.id.localeCompare(b.id)); p = candidates[0]; }
      if (p.firstStart === null) p.firstStart = time; addSegment(segments, p.id, time, time + 1); time++; p.remaining--; from = p.id;
      if (p.remaining === 0) { p.completion = time; complete++; }
    }
    return finish(ps, segments);
  }

  function roundRobin(processes, quantum, delay) {
    const ps = cloneProcesses(processes), segments = []; let time = 0, from = null, added = new Set(), done = 0, queue = [];
    const enqueue = () => ps.filter(p => p.arrival <= time && !added.has(p.id) && p.remaining > 0).sort((a, b) => a.arrival - b.arrival || a.id.localeCompare(b.id)).forEach(p => { queue.push(p); added.add(p.id); });
    while (done < ps.length) { enqueue(); if (!queue.length) { time = Math.min(...ps.filter(p => p.remaining > 0).map(p => p.arrival)); continue; }
      let p = queue.shift(); if (from && from !== p.id && delay > 0) { addSegment(segments, 'CS', time, time + delay); time += delay; enqueue(); }
      if (p.firstStart === null) p.firstStart = time; const run = Math.min(quantum, p.remaining); addSegment(segments, p.id, time, time + run); time += run; p.remaining -= run; enqueue();
      if (!p.remaining) { p.completion = time; done++; } else queue.push(p); from = p.id;
    } return finish(ps, segments);
  }

  function mlfq(processes, quantum, allotment, delay) {
    const ps = cloneProcesses(processes), segments = [], queues = [[], [], [], []]; let time = 0, from = null, done = 0, added = new Set();
    const enqueue = () => ps.filter(p => p.arrival <= time && !added.has(p.id) && p.remaining > 0).sort((a, b) => a.arrival - b.arrival || a.id.localeCompare(b.id)).forEach(p => { p.level = 0; p.used = 0; queues[0].push(p); added.add(p.id); });
    while (done < ps.length) { enqueue(); if (!queues.some(q => q.length)) { time = Math.min(...ps.filter(p => p.remaining > 0).map(p => p.arrival)); continue; }
      const level = queues.findIndex(q => q.length); let p = queues[level].shift(); if (from && from !== p.id && delay > 0) { addSegment(segments, 'CS', time, time + delay); time += delay; enqueue(); }
      if (p.firstStart === null) p.firstStart = time; const run = Math.min(quantum * (2 ** level), allotment - p.used, p.remaining); addSegment(segments, p.id, time, time + run, `Q${level}`); time += run; p.remaining -= run; p.used += run; enqueue();
      if (!p.remaining) { p.completion = time; done++; } else { if (p.used >= allotment && level < 3) { p.level = level + 1; p.used = 0; } queues[p.level].push(p); } from = p.id;
    } return finish(ps, segments);
  }

  function simulate(processes, algorithm, options = {}) {
    const delay = Number(options.contextSwitch || 0);
    if (algorithm === 'FIFO') return nonPreemptive(processes, algorithm, delay);
    if (algorithm === 'SJF') return nonPreemptive(processes, algorithm, delay);
    if (algorithm === 'SRTF') return srtf(processes, delay);
    if (algorithm === 'RR') return roundRobin(processes, Math.max(1, Number(options.quantum || 2)), delay);
    if (algorithm === 'MLFQ') return mlfq(processes, Math.max(1, Number(options.quantum || 2)), Math.max(1, Number(options.allotment || 4)), delay);
    throw new Error('Unknown algorithm');
  }
  return { simulate };
});
