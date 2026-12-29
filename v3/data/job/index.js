/**
    MyGet - A multi-thread downloading library
    Copyright (C) 2014-2022 [Chandler Stimson]

    This program is free software: you can redistribute it and/or modify
    it under the terms of the Mozilla Public License as published by
    the Mozilla Foundation, either version 2 of the License, or
    (at your option) any later version.
    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    Mozilla Public License for more details.
    You should have received a copy of the Mozilla Public License
    along with this program.  If not, see {https://www.mozilla.org/en-US/MPL/}.

    GitHub: https://github.com/chandler-stimson/live-stream-downloader/
    Homepage: https://webextension.org/listing/hls-downloader.html
*/

/* global parse, MyGet, network, extract, helper, addEntries */

const args = new URLSearchParams(location.search);

const tabId = Number(args.get('tabId')); // original tab
const progress = document.getElementById('current-progress');

const events = {
  before: new Set(), // before download begins
  after: new Set() // after download ends
};

document.title = 'Inspecting tab...';
Promise.all([
  tabId ? extract.storage(tabId) : [],
  tabId ? extract.performance(tabId): [],
  tabId ? extract.player(tabId) : []
]).then(async ([storageEntries, performanceEntries, playerEntries]) => {
  const entries = new Map();
  if (args.get('extra') === 'true') {
    try {
      const links = await new Promise(resolve => chrome.runtime.sendMessage({
        method: 'get-extra',
        tabId
      }, resolve));

      for (const url of links) {
        entries.set(url, {url});
      }
    }
    catch (e) {
      console.error(e);
    }
  }

  try {
    for (const entry of (playerEntries || [])) {
      entries.set(entry.url, entry);
    }
  }
  catch (e) {}
  try {
    for (const entry of (performanceEntries || [])) {
      entries.set(entry.url, entry);
    }
  }
  catch (e) {}
  // overwrite performanceEntries which does not include details
  try {
    for (const entry of (storageEntries || [])) {
      entries.set(entry.url, entry);
    }
  }
  catch (e) {}

  // append: accepts both JSON and url as value
  for (const s of args.getAll('append')) {
    try {
      const o = JSON.parse(s);
      if (o.url) {
        entries.set(o.url, o);
      }
    }
    catch (e) {
      entries.set(s, {
        url: s
      });
    }
  }

  let forbiddens = 0;
  // remove forbidden links
  const blocked = await network.blocked();
  for (const [stream, entry] of entries.entries()) {
    entry.blocked = blocked({
      host: args.get('href'),
      stream
    });
    if (entry.blocked.value) {
      forbiddens += 1;
    }
  }

  await addEntries(entries);

  // forbidden
  document.getElementById('forbiddens').textContent = forbiddens;
  if (forbiddens) {
    document.body.classList.add('forbidden');
  }
});

const error = e => {
  console.warn(e);
  document.title = e?.message;
  document.body.dataset.mode = 'error';
};

const download = async (segments, file, codec = '') => {
  document.body.dataset.mode = 'download';
  progress.value = 0;

  // remove discontinuity
  const timelines = {};
  for (const segment of segments) {
    timelines[segment.timeline] = timelines[segment.timeline] || [];
    timelines[segment.timeline].push(segment);
  }
  const timingObjects = Object.entries(timelines);

  if (timingObjects.length > 1) {
    const msg = `This M3U8 media file contains different timelines, each usually representing a separate piece of ` +
      `media (short timelines are often ads). Choose the timeline you want to download. You can repeat the process ` +
      `to download more timelines later. It's best to download each timeline separately, but you can also download ` +
      `all segments into one file (though it might not play properly).`;

    // select the longest timeline
    let suggested = 0;
    let largestObject = 0;
    for (const [id, a] of timingObjects) {
      if (largestObject < a.length) {
        suggested = id;
        largestObject = a.length;
      }
    }
    const selected = await self.prompt(msg + `

${timingObjects.map(([id, a]) => {
    return id + ' (includes ' + a.length + ' segments)';
  }).join('\n')}`, {
      ok: 'Select a Timeline',
      extra: ['Download Each Separately', 'Ignore Timelines'],
      no: 'Cancel',
      value: suggested
    }, true);

    if (selected === 'extra-0') {
      const jobs = [];
      for (const [timeline, segments] of timingObjects) {
        const name = file.name.replace(/\.(?=[^.]+$)/, '-' + timeline + '.');
        jobs.push({name, segments});
      }
      // delete the picked file; only present in OPFS (Firefox), a no-op in Chrome
      self.removeOPFSFile?.(file);
      return self.batch(jobs, codec);
    }
    else if (selected !== 'extra-1') {
      segments = timelines[selected];
    }
  }
  if (Array.isArray(segments) === false) {
    throw Error('UNKNOWN_TIMELINE');
  }

  // remove duplicated segments (e.g. video/fMP4)
  const links = [];
  segments = segments.filter(segment => {
    if (links.indexOf(segment.uri) === -1) {
      links.push(segment.uri);
      return true;
    }
    return false;
  });

  // segment with initialization map
  segments = segments.map(segment => {
    if (segment.map) {
      const uri = segment.map.resolvedUri || segment.map.uri;
      if (uri && uri !== segment.uri) {
        return [{
          ...segment,
          ...segment.map,
          cache: true // cache this fetch
        }, segment];
      }
    }
    return segment;
  }).flat();

  const stat = {
    fetched: 0,
    current: 0,
    total: segments.length
  };

  const myGet = new MyGet();
  myGet.meta['base-codec'] = codec;

  // stats
  myGet.monitor = new Proxy(myGet.monitor, {
    apply(target, self, args) {
      const [, position, chunk] = args;
      stat.current = Math.max(stat.current, position);
      stat.fetched += chunk.byteLength;

      return Reflect.apply(target, self, args);
    }
  });

  Object.assign(myGet.options, await chrome.storage.local.get({
    'threads': MyGet.OPTIONS.threads,
    'thread-timeout': MyGet.OPTIONS['thread-timeout'],
    'error-tolerance': MyGet.OPTIONS['error-tolerance']
  }));

  // instead of breaking, let the user retry
  myGet.options['error-handler'] = (e, source, href) => {
    return self.prompt(`Connection to the server is broken (${source} -> ${e.message})!

Use the box below to update the URL`, {
      ok: 'Retry',
      no: 'Cancel',
      value: href
    }, true).then(v => {
      if (v) {
        try {
          new URL(v);
          return v;
        }
        catch (e) {
          console.info('URL replacement ignored', e);
        }
      }
    });
  };

  console.info('MyGet Instance', myGet);

  const updateProgress = () => {
    // downloading a single segment file
    if (stat.total === 1) {
      if (myGet.sizes.has(0)) {
        const percent = stat.fetched / myGet.sizes.get(0) * 100;
        document.title =
          percent.toFixed(1) + `% fetched [${MyGet.size(stat.fetched)}/${MyGet.size(myGet.sizes.get(0))}]` +
          ` [Threads: ${myGet.actives}]`;

        progress.value = stat.fetched;
        progress.max = myGet.sizes.get(0);
      }
      else {
        document.title = MyGet.size(stat.fetched) + ' fetched...';
      }
    }
    // downloading multiple segment file
    else {
      document.title = (stat.current / stat.total * 100).toFixed(1) +
        `% fetched [${stat.current}/${stat.total}] (${MyGet.size(stat.fetched)})` + ` [Threads: ${myGet.actives}]`;

      progress.value = stat.current;
      progress.max = stat.total;
    }
    //
    if (self.aFile?.stat) {
      document.title += ' Job [' + self.aFile.stat.index + '/' + self.aFile.stat.total + ']';
    }
    else if (self.queueStat) {
      document.title += ' Queue [' + self.queueStat.index + '/' + self.queueStat.total + ']' +
        (file.name ? ' ' + file.name : '');
    }
  };

  const timer = setInterval(updateProgress, 750);

  try {
    // make the staged (OPFS; Firefox) file persistent so this long download cannot
    // be evicted mid-way; the user's response is awaited before the download continues
    await self.requestPersistentStorage?.();

    // attach disk writer
    await myGet.attach(file);

    // download
    await myGet.fetch(segments);

    // render the terminal 100% before the interval stops and the mode flips
    // to 'done' (which hides #progress); fetch() resolved, so the counters can
    // be forced to their final values. Without this the 750 ms sampler leaves
    // the bar below 100% when the next queued job starts (#199).
    if (stat.total === 1) {
      if (myGet.sizes.has(0)) {
        stat.fetched = myGet.sizes.get(0);
      }
      else if (stat.fetched) {
        // size was unknown until completion; the fetched total is the size
        myGet.sizes.set(0, stat.fetched);
      }
    }
    else {
      // stat.current tracks the highest segment index seen, max total - 1
      stat.current = stat.total;
    }
    updateProgress();
    if (self.queueStat) {
      // count this job as completed while #progress is still visible
      document.getElementById('global-progress').value = self.queueStat.index;
    }
    clearInterval(timer);

    // let the browser paint the full bar for one frame before switching modes;
    // the timeout keeps a hidden/occluded window (rAF paused) from stalling the queue
    await new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled === false) {
          settled = true;
          resolve();
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(finish));
      setTimeout(finish, 100);
    });

    document.title = 'Done. Media is ready!' +
      (self.queueStat ? ' Queue [' + self.queueStat.index + '/' + self.queueStat.total + ']' : '');
    if ('download' in file) { // Firefox
      file.download(file.name);
    }

    // try to rename
    if (myGet.meta.name && myGet.meta.ext && file.move) {
      const name = myGet.meta.name + '.' + myGet.meta.ext;
      if (name !== file.name) {
        const button = document.querySelector('[data-active=true] [data-id=rename]');
        if (button) {
          button.disabled = false;
          button.onclick = e => {
            if (confirm(`Rename media from "${file.name}" to "${name}"?

-> This will overwrite an existing file with the same name.`)) {
              file.move(name).catch(e => self.notify(e.message));
              e.currentTarget.disabled = true;
            }
          };
        }
      }
    }

    document.body.dataset.mode = 'done';
  }
  catch (e) {
    // the download did not complete; delete the local (OPFS) copy.
    // this is a no-op when the file is on the user's disk (Chrome)
    self.removeOPFSFile?.(file);
    error(e);
  }
  clearInterval(timer);
};

/* queued entries wait on an unlimited promise until the user presses Start */
const queue = new Map(); // label -> {controller, resolve, promise, file, button}

/* prevent accidental closing while jobs are queued (#199); a running download
   is already guarded by the beforeunload handler registered per run */
const stopQueueClose = e => {
  e.preventDefault();
  e.returnValue = 'Queued downloads...';
};

/* the batch button enables with two or more queued jobs, and the window is
   guarded against closing while any job is queued (#199) */
const syncStartQueue = () => {
  const b = document.getElementById('start-queue');
  if (b) {
    b.disabled = queue.size < 2;
  }
  if (queue.size) {
    addEventListener('beforeunload', stopQueueClose);
  }
  else {
    removeEventListener('beforeunload', stopQueueClose);
  }
};

/* queued entries start via the Download button and cancel via the Queue button */
const setQueued = (div, queued) => {
  const download = div.querySelector('[data-id=download]');
  const q = div.querySelector('[data-id=queue]');
  if (queued) {
    // keep the current labels so that they can be restored (they may be localized)
    download.dataset.label = download.value;
    q.dataset.label = q.title;
    q.dataset.ariaLabel = q.getAttribute('aria-label') || 'Queue';
    download.value = 'Start';
    download.dataset.action = 'start';
    q.dataset.action = 'cancel';
    q.title = 'Cancel Queue';
    q.setAttribute('aria-label', 'Cancel Queue');
  }
  else {
    download.value = download.dataset.label || download.value;
    q.title = q.dataset.label || q.title;
    q.setAttribute('aria-label', q.dataset.ariaLabel || 'Queue');
    delete download.dataset.label;
    delete q.dataset.label;
    delete q.dataset.ariaLabel;
    download.dataset.action = 'download';
    q.dataset.action = 'queue';
  }
};

{
  // double ESC (within 1 second) cancels all queue items at once;
  // programmatic (e.isTrusted === false) invocations skip the confirmation
  let stamp = 0;
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') {
      stamp = 0;
      return;
    }
    const now = Date.now();
    if (stamp && now - stamp < 1000) {
      stamp = 0;
      if (queue.size && (e.isTrusted === false || confirm('Cancel all queued downloads?'))) {
        for (const [div, record] of queue) {
          record.controller.abort(Error('QUEUE_ABORT')); // rejects the unlimited promise
          setQueued(div, false);
          // the download never started; remove the leftover pick (OPFS only)
          self.removeOPFSFile?.(record.file);
        }
        queue.clear();
        syncStartQueue();
        self.notify('Queue canceled');
      }
    }
    else {
      stamp = now;
    }
  });
}

/* prepare the changes that a rejected save request requires; null when there is nothing to adjust */
const adjust = opts => {
  const msgs = [];

  // remove illegal or problematic characters from the suggested name for Windows, macOS, Linux
  // https://github.com/chandler-stimson/live-stream-downloader/issues/46
  let name = opts.suggestedName || '';
  const n = name.replace(
    /[\\/:*?"<>|\0]|^[\s.]+|[\s.]+$|[~`!@#$%^&+={}[\];,]/g,
    '_'
  );
  if (n !== name) {
    msgs.push(`The file name "${name}" contains unsupported characters and is replaced by "${n}".`);
    name = n;
  }

  // the file type filter must be dropped when a MIME type or an extension is not acceptable
  const types = Array.isArray(opts.types) ? opts.types : [];
  const accept = types[0]?.accept;
  const invalid = accept && Object.entries(accept).some(([mime, exts]) => {
    return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mime) === false ||
      exts.some(ext => /^\.[^.]{1,15}$/.test(ext) === false);
  });
  if (types.length && (!accept || invalid)) {
    msgs.push('The requested file type filter is rejected by the file dialog and will be removed. The "All files" filter can then be used to select any file name.');
    return {
      name,
      dropTypes: true,
      msg: msgs.join('\n')
    };
  }

  return msgs.length ? {
    name,
    msg: msgs.join('\n')
  } : null;
};

/* ask user for picking a location; when the request fails, report the required changes
   to the user and let the dialog itself provide the user gesture that each retried request needs */
const pickSaveFile = async opts => {
  let attempts = 0;
  let firstError = null;
  for (;;) {
    try {
      // use the original name
      return await window.showSaveFilePicker(opts);
    }
    catch (e) {
      if (e?.name !== 'AbortError') {
        console.error(e);
      }
      firstError = firstError || e;
      attempts += 1;

      // do not retry endlessly; the first error is the actual cause
      if (attempts >= 3) {
        throw firstError;
      }
      // an unknown error cannot be fixed by retrying with a fresh gesture
      if (e?.name !== 'AbortError' && e instanceof TypeError === false) {
        throw e;
      }

      const proposal = adjust(opts);
      try {
        // activating this dialog hands its user gesture over to the retried picker call below
        const name = await self.prompt(proposal ? `The file dialog rejected this request.

${proposal.msg}

Update the file name and retry?` : `The file dialog request was aborted before it could be shown.

Update the file name and retry?`, {
          ok: 'Retry',
          no: 'Cancel',
          value: proposal ? proposal.name : (opts.suggestedName || '')
        });

        if (name) {
          opts.suggestedName = name;
        }
        else {
          // the user cleared the box; let the file dialog suggest a name
          delete opts.suggestedName;
        }
        if (proposal?.dropTypes) {
          delete opts.types;
        }
      }
      catch {
        // the user canceled the dialog; keep the original picker error
        throw firstError;
      }
    }
  }
};

const run = async (div, picked, button) => {
  const label = button.value; // preserve for restoring (it may be localized)
  // set by the Start Queue Download batch (tools.js); empty for manual runs
  const queueLabel = self.queueStat ?
    ' Queue [' + self.queueStat.index + '/' + self.queueStat.total + ']' : '';
  document.body.dataset.mode = 'prepare';

  // used by the catch below to remove a picked-but-unused file (OPFS only)
  let file = null;

  try {
    div.dataset.active = true;

    file = picked || self.aFile;
    // a manual single pick always suggests the plain name: clear any numbering
    // a batch left on this entry (picked/aFile paths keep theirs; opts is
    // unused then)
    if (!file) {
      delete div.meta.index;
    }
    const opts = helper.options(div);
    // ask user for picking
    if (!file) {
      // example for failing download
      // {suggestedName: 'x.mkv', types: [{description: 'V', accept: {'video/x-matroska': ['.verylongextensionfile']}}]}
      file = await pickSaveFile(opts);
    }

    button.value = 'Processing...';

    // run pre
    for (const callback of events.before) {
      await callback(div.entry);
    }

    if (div.entry instanceof File) {
      await new Promise((resolve, reject) => {
        document.title = 'Parsing M3U8 manifest ...' + queueLabel;
        document.body.dataset.mode = 'parse';
        const reader = new FileReader();
        reader.onload = () => parse(reader.result, file, undefined, undefined, (segments, file, codec) => {
          document.title = 'Downloading ' + segments[0].base + queueLabel;
          return download(segments, file, codec);
        }).then(resolve, reject);
        reader.readAsText(div.entry, 'utf-8');
      });
    }
    else {
      if (helper.downloadable(div)) {
        document.title = 'Downloading ' + div.entry.url + queueLabel;
        await download([{
          uri: div.entry.url
        }], file);
      }
      else {
        document.title = 'Parsing M3U8 manifest ...' + queueLabel;
        document.body.dataset.mode = 'parse';
        await parse(div.entry.url, file, undefined, undefined, (segments, file, codec) => {
          document.title = 'Downloading ' + segments[0].base + queueLabel;
          return download(segments, file, codec);
        });
      }
    }
    div.classList.remove('error');
    div.classList.add('done');
  }
  catch (e) {
    // a picked but unused file must not be left behind (OPFS only; a no-op in Chrome)
    if (file?.opfsStaged) {
      self.removeOPFSFile?.(file);
    }
    // the user dismissed the file picker dialog; this is not an error
    if (e?.name === 'AbortError') {
      document.body.dataset.mode = 'ready';
      self.notify('The file dialog was dismissed; press the download button to try again.', 5000);
    }
    else {
      div.classList.remove('done');
      div.classList.add('error');
      error(e);
    }
  }

  // run post; callbacks are awaited and isolated so that a throwing or
  // rejecting callback neither escapes as an unhandled rejection nor stops
  // the remaining callbacks (Download Selected's next() is one of them) (#199).
  // Awaiting next() only awaits its dispatch of the next job (a click), never
  // that job's download, so the batch chain cannot deadlock or nest deeply.
  for (const callback of events.after) {
    try {
      /* success, done */
      await callback(
        document.body.dataset.mode === 'done',
        self.aFile?.stat ? self.aFile.stat.index === self.aFile.stat.total : true
      );
    }
    catch (e) {
      console.warn(e);
    }
  }

  button.value = label;
  div.dataset.active = false;
};

document.getElementById('hrefs').onsubmit = async e => {
  e.preventDefault();
  const button = e.submitter;
  const div = button.closest('label');

  // dispatch on the stable action (button.value may be localized)
  const action = button.dataset.action;

  /* a running batch (Download Selected / Start Queue Download, tools.js) owns
     the submit buttons: manual queue/start/download presses would interleave
     a second driver into it. Download Selected's own clicks carry a one-shot
     token (self.nextDownloadButton, consumed here during the synchronous
     click dispatch) so they are not blocked by that flag; cancel always
     stays available so a queued job can still be dropped mid-batch */
  const isBatchClick = button === self.nextDownloadButton;
  if (isBatchClick) {
    delete self.nextDownloadButton;
  }
  if (((action === 'start' || action === 'queue') &&
    (self.queueRunning || self.downloadAllRunning)) ||
    (action === 'download' &&
      (self.queueRunning || (self.downloadAllRunning && !isBatchClick)))) {
    self.notify('Please wait for the current batch to finish.');
    return;
  }

  // queue: pick the location now; the download continues once Start is pressed
  if (action === 'queue') {
    document.body.dataset.mode = 'prepare';
    // used by the catch below to remove a picked-but-unqueued file (OPFS only)
    let file = null;
    try {
      // suggest the first name that is free among the pending queue picks.
      // Numbering starts at 1 when Strict Batch Numbering is on, or when the
      // name is duplicated anywhere in the job list (later picks are not
      // known yet, so the list is the group; the first queued duplicate then
      // suggests - 1, the next pending one - 2, ...). A name used only once
      // in the list keeps its plain form when free. The suggestion stays
      // editable in the save dialog, so picking the same name in a different
      // folder remains possible. OPFS-staged handles (Firefox polyfill)
      // carry a random '<rand> - ' name prefix that is not part of the
      // downloaded name, so strip it when comparing.
      const effectiveName = f => {
        if (!f?.name) {
          return '';
        }
        return f.opfsStaged && f.name.includes(' - ') ?
          f.name.slice(f.name.indexOf(' - ') + 3) : f.name;
      };
      const taken = new Set([...queue.values()].map(r => effectiveName(r.file)).filter(Boolean));
      const base = helper.baseName(div);
      let inList = 0;
      for (const entry of document.querySelectorAll('#hrefs .entry')) {
        if (helper.baseName(entry) === base) {
          inList += 1;
        }
      }
      const numbered = document.getElementById('strict-batch-numbering')?.checked || inList > 1;
      helper.freeName(div, taken, numbered);

      file = await pickSaveFile(helper.options(div));

      const record = {
        controller: new AbortController(),
        file,
        button: div.querySelector('[data-id=download]')
      };
      record.promise = new Promise((resolve, reject) => {
        record.resolve = resolve;
        // abort listener rejects the unlimited promise
        record.controller.signal.addEventListener('abort', () => {
          reject(record.controller.signal.reason || Error('QUEUE_ABORT'));
        });
      });
      record.promise.then(() => {
        if (queue.delete(div)) {
          setQueued(div, false);
          syncStartQueue();
          run(div, record.file, record.button);
        }
      }, () => {});

      queue.set(div, record);
      setQueued(div, true);
      syncStartQueue();
      self.notify('Press Start to begin, or Start Queue Download for all queued jobs. Press Esc twice to cancel all queued jobs.', 5000);
      document.body.dataset.mode = 'ready';
    }
    catch (e) {
      // the file was picked but never queued; do not leave it behind (OPFS only)
      if (file?.opfsStaged) {
        self.removeOPFSFile?.(file);
      }
      // the user dismissed the file picker dialog; this is not an error
      if (e?.name === 'AbortError') {
        document.body.dataset.mode = 'ready';
        self.notify('The file dialog was dismissed; press the queue button to try again.', 5000);
      }
      else {
        div.classList.remove('done');
        div.classList.add('error');
        error(e);
      }
    }
    return;
  }

  // Start resolves the queued promise; the continuation starts the download
  if (action === 'start') {
    queue.get(div)?.resolve();
    return;
  }

  // remove a single job from the queue
  if (action === 'cancel') {
    const record = queue.get(div);
    if (record) {
      record.controller.abort(Error('QUEUE_ABORT')); // rejects the unlimited promise
      queue.delete(div);
      setQueued(div, false);
      syncStartQueue();
      // the download never started; remove the leftover pick (OPFS only)
      self.removeOPFSFile?.(record.file);
    }
    return;
  }

  run(div, null, button);
};
