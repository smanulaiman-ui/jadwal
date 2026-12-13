/* Jadwal - trip screens: ready-up card, countdown, relocation prompts, party leader controls, navigation banner.
 * The rules live in js/trip.js; this file shows them and performs the actions this phone is responsible for. */
(function (root) {
  'use strict';
  const T = root.JadwalTrip;
  const SETTLE_MS = 3000;            // let the relay replay arrive before acting on the member list
  const INTRO_MS = 60000;          // how recent a trip start still gets the animation
  const MOVE_WAIT_MS = 15000;        // after approval, wait this long for a fresh location before recalculating

  function create(ctx) {
    const { state, $, svg, esc, fmtKm, fmtMin, map, haversine } = ctx;
    let u = null, timer = 0;
    const fresh = () => ({ openRound: 0, awaitVote: false, attachedAt: Date.now(), spotKey: '', status: 'lobby', leader: null, dueAt: 0, approved: null,
      leadAt: 0, drift: null, lastPos: null, driftAsk: false, confirmRemove: null, closeAt: 0, asked: null, voteKey: undefined, votesSeen: new Set(), nav: false,
      follow: true, arrived: false, joinedNav: false, cardKey: '', promptKey: '', trail: new Map(), profileId: null, profileTimer: 0, moving: false, want: null, revealing: false });

    const P = () => state.party;
    const myRec = () => P().members.get(P().me.id);
    const isLeader = () => P().trip.leader === P().me.id;
    const nameOf = (id) => (P().members.get(id) || P().left.get(id) || {}).name || 'A friend';
    const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const iAmReady = () => P().me.ready > (P().trip.endedAt || 0);

    /* ---------------- statuses: from movement and distance to the spot ---------------- */
    const MODE_NAMES = { car: 'Car', moto: 'Bike', bus: 'Bus', walk: 'On foot' };
    function track(members, now) {
      for (const m of members) if (m.lat != null) T.pushTrail(u.trail.get(m.id) || (u.trail.set(m.id, []), u.trail.get(m.id)), { lat: m.lat, lon: m.lon, road: ctx.roadMetres(m.id) }, now);
    }
    const riding = () => P().trip.status === 'going' && !!P().trip.spot && !T.holding(P().trip);
    function statusOf(m, now) {
      const spot = P().trip.spot;
      return T.memberStatus({ now, online: T.isOnline(m, now), ready: m.ready > (P().trip.endedAt || 0),
        straight: m.lat != null && spot ? haversine(m.lat, m.lon, spot.lat, spot.lon) : Infinity,
        road: ctx.roadMetres(m.id), trail: u.trail.get(m.id) || [] });
    }
    /* tapping a profile (a row, an avatar or a pin) opens a small card with what they are doing */
    function renderProfile() {
      const box = $('profileCard'), m = u && u.profileId && P() && P().members.get(u.profileId);
      if (!m) { box.hidden = true; return; }
      const now = Date.now(), trip = P().trip, spot = trip.spot, i = P().list().findIndex((x) => x.id === m.id);
      const st = trip.status === 'going' && !T.holding(trip) ? statusOf(m, now) : null;
      const road = trip.status === 'going' && spot ? ctx.roadMetres(m.id) : Infinity;
      const ago = m.me ? 'just now' : (s => (s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`))(Math.max(0, Math.round((now - m.seen) / 1000)));
      const rows = [];
      if (isFinite(road) && spot) rows.push(`${fmtKm(road)} by road to ${esc(spot.name)}`);
      rows.push(`${MODE_NAMES[m.mode] || 'Car'} · location updated ${ago}`);
      if (m.id === P().trip.leader) rows.push('Party leader');
      box.dataset.key = st ? st.key : 'plain';
      box.innerHTML = `<span class="avatar" style="background:${ctx.colour(i)}">${esc((m.name[0] || '?').toUpperCase())}</span>
        <span class="grow"><b>${esc(m.name)}${m.me ? ' (you)' : ''}</b><em class="chip">${st ? st.label : T.isOnline(m, now) ? (m.ready > (trip.endedAt || 0) ? 'Ready' : 'Not ready') : 'Offline'}</em>
        ${rows.map((r) => `<small>${r}</small>`).join('')}</span>`;
      box.hidden = false;
    }
    function profile(id) {
      if (!u || !P() || !P().members.get(id)) return;
      u.profileId = id; clearTimeout(u.profileTimer);
      const box = $('profileCard'); box.hidden = true; renderProfile(); box.style.animation = 'none'; void box.offsetWidth; box.style.animation = '';
      u.profileTimer = setTimeout(closeProfile, 9000);
    }
    function closeProfile() { if (!u) return; u.profileId = null; clearTimeout(u.profileTimer); $('profileCard').hidden = true; }

    /* ---------------- actions ---------------- */
    function toggleReady() {
      const ready = iAmReady() ? 0 : Date.now();
      if (ready && P().me.lat == null) { ctx.toast('Set your location first: turn on live location or tap the map.'); return; }
      // read before updating: the last "ready" starts the trip inside update(), and that start plays its own intro
      const joining = P().trip.status === 'going' && !T.holding(P().trip);
      P().update({ ready }, { urgent: true });
      if (ready && joining) startNav();
      if (!ready) stopNav();
      sync();
    }
    /** Lock a meetup spot (at the start, or when it moves). Either way a place vote opens around it. */
    function lockSpot({ start = false } = {}) {
      const members = P().list();
      const s = ctx.computeSpot(null);
      if (!s) return false;
      const now = Date.now();
      P().setTrip({ status: 'going', spot: { lat: s.lat, lon: s.lon, name: s.name }, eta: s.eta, at: now, moved: start ? 0 : now,
        round: !ctx.hasPlaces || ctx.hasPlaces(s) ? now : 0,      // nothing to vote on: no vote
        startedAt: start || !P().trip.startedAt ? now : P().trip.startedAt });
      return members.length > 0;
    }
    function endTrip() {
      const now = Date.now();
      P().setTrip({ status: 'lobby', spot: null, endedAt: now, at: now, startedAt: 0, eta: 0, round: 0, moved: 0, cut: null });
      sync();
    }
    function vote(reqId, yes) {
      const votes = { ...P().me.votes, [reqId]: yes };
      for (const k of Object.keys(votes).slice(0, -6)) delete votes[k];
      P().update({ votes }, { urgent: true });
      sync();
    }
    function askMove() {
      u.driftAsk = false;
      const at = Date.now();
      P().update({ move: { id: `m:${P().me.id}:${at}`, at } }, { urgent: true });
      sync();
    }
    function cancelMove() { P().update({ move: null }, { urgent: true }); sync(); }
    function removeMember(id) {
      u.confirmRemove = null;
      const name = nameOf(id), trip = P().trip;
      const cut = trip.status === 'going' ? { id, name, at: Math.max(Date.now(), trip.at + 1) } : null;
      P().setTrip({ removed: [...trip.removed, id], cut });
      if (!cut) ctx.toast(`${name} was removed from the party`);
      sync();
    }

    function ride() {
      if (iAmReady()) startNav(); else ctx.toast('Navigation started. Tap "I\'m ready" to join.', 6000);
    }

    /** A new spot (or none): forget the old measurement and take today's distance as the starting point. */
    function restartDrift(onTrip) {
      u.drift = null; u.lastPos = null;
      const me = myRec();
      if (!onTrip || !me || me.lat == null) return;
      const metres = ctx.roadMetres(me.id);
      if (!isFinite(metres)) return;                       // no route yet: the next route update starts it
      u.drift = T.driftTracker(); T.stepDrift(u.drift, metres); u.lastPos = [me.lat, me.lon];
    }

    /* ---------------- the heartbeat: react to the shared state ---------------- */
    function sync() {
      if (!u || !P() || !state.g) return;
      const party = P(), trip = party.trip, now = Date.now(), me = party.me.id;
      if (trip.removed.includes(me)) {
        ctx.leaveParty();
        showPrompt('removed', { title: 'You were removed', text: 'The party leader removed you from this party.', buttons: [{ label: 'OK', primary: true, run: hidePrompt }] });
        return;
      }
      const members = party.list(), left = party.leftList(), online = party.connected();
      const settled = online && now - u.attachedAt > SETTLE_MS;     // only a connected phone acts for the party

      // a place vote just closed (the winner is already the trip's spot)
      let closed = 0;
      if (trip.status === 'going' && trip.round) u.openRound = trip.round;
      else { if (trip.status === 'going') closed = u.openRound || 0; u.openRound = 0; }
      const result = closed ? T.tally(members, { endedAt: closed }, party.code) : null;
      const chosen = result && trip.spot && result.places.find((p) => p.lat === trip.spot.lat && p.lon === trip.spot.lon);

      // the locked spot changed (start, move, end)
      const key = trip.status === 'going' && trip.spot ? `${trip.at}:${trip.spot.lat}:${trip.spot.lon}` : '';
      if (key !== u.spotKey) {
        const was = u.spotKey; u.spotKey = key;
        u.driftAsk = false; u.approved = null; u.arrived = false; u.revealing = false;
        if (!key || !was) u.awaitVote = false;
        if (party.me.move && party.me.move.at <= trip.at) party.update({ move: null }, { urgent: true });
        ctx.setSpot(key ? trip.spot : null);
        // measure drifting from where I am NOW: waiting for my next move would swallow that move as the starting point
        restartDrift(key);
        if (key && !was) {
          u.joinedNav = false;
          const shown = u, started = trip.startedAt, go = () => {
            // left, or this trip is over (the spot itself may already have moved to the winning place)
            if (u !== shown || !P() || P().trip.status !== 'going' || P().trip.startedAt !== started) return;
            if (T.holding(P().trip)) {                              // the ping is out: choose a place first
              u.awaitVote = true;
              ctx.toast('Vote on where to meet. The ride starts after the vote.', 6000);
              if (ctx.openPlaces) ctx.openPlaces();
            } else ride();
          };
          // a trip that has only just started opens with the search animation; a phone joining later skips it
          if (now - trip.startedAt >= INTRO_MS) go();
          else if (ctx.startShow) ctx.startShow(trip.spot.name, go);
          else if (ctx.playRace) ctx.playRace(go); else go();
        } else if (key) {
          if (u.moving) { u.moving = false; if (ctx.endMoving) ctx.endMoving(); }       // the new spot is here: the search replays next
          if (!(chosen && ctx.revealWinner)) ctx.toast(`New meetup spot: ${trip.spot.name}`, 6000);
          if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
          // a relocation: replay the search from where everyone is now, then offer places to vote on
          if (trip.moved && trip.moved === trip.at && now - trip.moved < INTRO_MS) {
            if (!trip.round) ctx.toast('No places near the new spot, so there is no vote', 5000);
            const shown = u, open = () => { if (u === shown && P() && P().trip.round && ctx.openPlaces) ctx.openPlaces(); };
            if (ctx.playRace) ctx.playRace(open); else open();
          }
        } else {
          stopNav();
          party.update({ ready: 0, move: null, votes: {}, pick: null }, { urgent: true });
          ctx.toast('Trip ended');
        }
      }

      if (closed) {
        const first = u.awaitVote; u.awaitVote = false;       // the first vote: this phone has not started riding yet
        if (chosen && ctx.revealWinner) {
          const shown = u, started = trip.startedAt;
          u.revealing = true;                                     // the navigation cards wait until the result is acknowledged
          ctx.revealWinner({ places: result.places, winner: chosen.key, tied: result.tied,
            button: first ? "I'm ready" : 'OK', autoMs: first ? 20000 : 6000 }, () => {
            if (u === shown) { u.revealing = false; renderBanner(); }
            if (!first || u !== shown || !P() || P().trip.status !== 'going' || P().trip.startedAt !== started) return;
            if (!iAmReady()) P().update({ ready: Date.now() }, { urgent: true });
            startNav(); sync();
          });
        } else if (first) ride();
      }

      if (trip.leader !== u.leader) {
        if (u.leader) ctx.toast(trip.leader === me ? 'You are now the party leader' : `${nameOf(trip.leader)} is now the party leader`, 5000);
        u.leader = trip.leader; u.confirmRemove = null;
      }

      if (settled && trip.leader) {
        // ready-up: start when everyone is ready, or 2:30 after a majority was
        if (trip.status === 'lobby') {
          const r = T.readiness(members, trip, now);
          if (!r.due || members.filter((m) => m.lat != null).length < 2) u.dueAt = 0;
          else {
            u.dueAt = u.dueAt || now;
            if (now - u.dueAt >= T.electionDelay(members, trip, me, now)) { u.dueAt = 0; lockSpot({ start: true }); return; }
          }
        }
        // leader offline too long: the successor claims the role
        const next = T.nextLeader(members, left, trip, now, (m) => ctx.roadMetres(m.id));
        if (next !== me) u.leadAt = 0;
        else { u.leadAt = u.leadAt || now; if (now - u.leadAt >= 4000) { u.leadAt = 0; party.setTrip({ leader: me }); return; } }
      }

      u.want = null;                       // set below while a relocation is being asked or carried out
      const all = T.requests(members, left, trip, now), req = all.find((r) => !r.rejected) || null;
      if (u.asked && all.some((r) => r.id === u.asked && r.rejected)) ctx.toast('Carrying on to the same spot', 5000);
      u.asked = req && req.why !== 'move' ? req.id : null;
      if (party.me.move && all.some((r) => r.id === party.me.move.id && r.rejected)) {
        party.update({ move: null }, { urgent: true });
        ctx.toast('Someone said no. Keeping this spot.', 5000);
      }
      if (req && req.approved && online) {
        const sig = members.map((m) => `${m.id}:${m.lat}:${m.lon}`).join('|');
        if (!u.approved || u.approved.id !== req.id) u.approved = { id: req.id, since: now, sig };
        u.want = { title: 'Moving the meetup', text: 'Everyone agreed. Finding the new spot' };
        const a = u.approved, asker = req.by && members.find((m) => m.id === req.by);
        // "recalculate on the next location update"; the requester does it, others step in if they cannot
        const fresh = sig !== a.sig || now - a.since >= MOVE_WAIT_MS;
        const delay = asker && T.isOnline(asker, now) ? (req.by === me ? 0 : MOVE_WAIT_MS + T.electionDelay(members, trip, me, now) + 8000)
          : T.electionDelay(members, trip, me, now);
        if (fresh && now - a.since >= delay) { lockSpot(); return; }
      } else u.approved = null;

      // close the place vote: one phone moves the trip to the winner (no votes: the ping stays)
      const round = T.voteRound(members, trip, now, party.code);
      if (settled && round && round.done) {
        u.closeAt = u.closeAt || now;
        if (now - u.closeAt >= T.electionDelay(members, trip, me, now)) {
          u.closeAt = 0;
          const w = round.tally.winner, s = w && ctx.computeSpot(w);
          party.setTrip(s ? { spot: { lat: s.lat, lon: s.lon, name: s.name }, eta: s.eta, round: 0, moved: 0 } : { round: 0, moved: 0 });
          return;
        }
      } else u.closeAt = 0;

      track(members, now);
      shareVotes(members, trip);
      renderCard(members, left, now);
      if (u.profileId) renderProfile();
      renderPrompt(members, req, now);
      if (u.want) { u.moving = true; if (ctx.showMoving) ctx.showMoving(u.want); }
      else if (u.moving) { u.moving = false; if (ctx.endMoving) ctx.endMoving(); }      // answered, withdrawn or done: back to the map
      renderBanner();
    }

    /* ---------------- place votes: tell the map screen when they change ---------------- */
    function shareVotes(members, trip) {
      const going = trip.status === 'going', round = T.voteRound(members, trip, Date.now(), P().code);
      const t = round ? round.tally : T.tally(members, trip, P().code), open = !!round;
      const key = JSON.stringify([going, trip.round, t.total, t.winner && t.winner.key, t.places.map((p) => [p.key, p.voters])]);
      if (key === u.voteKey) return;
      for (const p of t.places) for (const id of p.voters) {
        const seen = `${trip.endedAt}:${trip.round}:${id}>${p.key}`;      // announced again in a new vote
        if (u.voteKey !== undefined && open && id !== P().me.id && !u.votesSeen.has(seen)) ctx.toast(`${nameOf(id)} voted for ${p.name}`, 4000);
        u.votesSeen.add(seen);
      }
      u.voteKey = key;
      if (ctx.onVotes) ctx.onVotes(open ? t : null);
    }

    /* ---------------- ready-up / trip card ---------------- */
    function renderCard(members, left, now) {
      const party = P(), trip = party.trip, going = trip.status === 'going', leading = isLeader();
      const r = T.readiness(members, trip, now), waiting = going ? T.waitingRejoin(left, trip, now) : [];
      const round = T.voteRound(members, trip, now, party.code);
      const t = round ? round.tally : null;
      const pick = t && t.winner && `${t.voted} of ${t.total} voted · ${t.tied ? 'tie, coin flip: ' : t.complete ? 'chosen: ' : 'leading: '}${t.winner.name}`;
      const key = JSON.stringify([trip.status, trip.leader, members.map((m) => [m.id, m.name, m.ready > (trip.endedAt || 0), T.isOnline(m, now)]),
        waiting.map((w) => w.id), iAmReady(), pick, trip.round, riding() ? members.map((m) => statusOf(m, now).key) : 0]);
      $('tripCard').hidden = false;
      if (key !== u.cardKey) {
        u.cardKey = key;
        $('tripTitle').textContent = going ? 'Trip in progress' : 'Ready up';
        const ul = $('readyList'); const had = new Set([...ul.children].map((li) => li.dataset.id)); ul.innerHTML = '';
        members.forEach((m, i) => {
          const ready = m.ready > (trip.endedAt || 0), online = T.isOnline(m, now);
          const li = document.createElement('li'); li.className = 'ready-row' + (had.has(m.id) ? '' : ' enter'); li.dataset.id = m.id;
          li.innerHTML = `<span class="avatar small" style="background:${ctx.colour(i)}">${esc((m.name[0] || '?').toUpperCase())}</span>
            <span class="grow">${esc(m.name)}${m.me ? ' (you)' : ''}<small>${m.id === trip.leader ? 'Party leader · ' : ''}${riding() ? statusOf(m, now).label : !online ? 'Offline' : ready ? (going ? 'On the way' : 'Ready') : 'Not ready'}</small></span>
            <span class="state ${!online ? 'off' : ready ? 'yes' : ''}">${ready ? svg('check') : ''}</span>
            ${leading && !m.me ? `<button class="icon-btn del" aria-label="Remove ${esc(m.name)}">${svg('minus')}</button>` : ''}`;
          const del = li.querySelector('.del');
          if (del) del.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); u.confirmRemove = m.id; sync(); };
          li.onclick = () => profile(m.id);
          ul.appendChild(li);
        });
        const b = $('readyBtn');
        b.classList.toggle('on', iAmReady());
        b.innerHTML = iAmReady() ? `${svg('check')}<span>${going && !T.holding(trip) ? 'Stop my navigation' : "You're ready · tap to undo"}</span>`
          : `${svg('nav')}<span>${going ? "I'm ready · join navigation" : "I'm ready"}</span>`;
        $('endTrip').hidden = !(going && leading);
      }
      // live text: counts down every second without rebuilding the list
      let main, sub = '', frac = null;
      if (going) {
        const off = members.filter((m) => !T.isOnline(m, now)).map((m) => m.name);
        if (waiting.length) { main = `Waiting for ${waiting[0].name} to rejoin`; sub = 'The meetup spot stays until the timer ends'; frac = waiting[0].remaining / T.RULES.rejoinMs; }
        else if (round) { main = 'Vote on a place'; sub = pick || (T.holding(trip) ? 'The ride starts after the vote' : 'Open Places to meet. You can keep driving.'); frac = Math.min(1, round.remaining / T.RULES.placeVoteMs); }
        else { main = `Meeting near ${trip.spot ? trip.spot.name : 'the ping'}`; sub = off.length ? `${off.join(', ')} ${off.length > 1 ? 'are' : 'is'} offline · spot stays locked` : 'Spot is locked for everyone'; }
      } else {
        main = `${r.ready} of ${r.total} ready`;
        if (r.total < 2) sub = 'Invite a friend to get started';
        else if (r.majority && !r.all) { main = 'Waiting for the rest'; sub = `${r.ready} of ${r.total} ready · starts when the timer ends`; frac = r.remaining / T.RULES.countdownMs; }
        else if (r.all) sub = members.filter((m) => m.lat != null).length < 2 ? 'Waiting for locations' : 'Starting…';
        else sub = 'Starts when more than half are ready';
      }
      $('tripMain').textContent = main; $('tripSub').textContent = sub;
      const step = going ? (T.holding(trip) ? 1 : 2) : 0;
      [...$('tripSteps').children].forEach((li, i) => { li.classList.toggle('done', i < step); li.classList.toggle('now', i === step); });
      const ring = $('tripRing'); ring.hidden = frac === null;
      if (frac !== null) {
        ring.querySelector('.bar-ring').style.strokeDashoffset = String(100 * (1 - frac));
        $('tripClock').textContent = clock(!going ? r.remaining : waiting.length ? waiting[0].remaining : round.remaining);
      }
    }

    /* ---------------- prompts (one at a time) ---------------- */
    function showPrompt(key, { title, text, buttons = [] }) {
      const box = $('tripPrompt');
      const full = key + '|' + title + '|' + buttons.map((b) => b.label).join();
      $('promptText').textContent = text;
      if (!box.hidden && box.dataset.key === full) return;
      box.dataset.key = full; $('promptTitle').textContent = title;
      const row = $('promptButtons'); row.innerHTML = '';
      for (const b of buttons) {
        const el = document.createElement('button'); el.textContent = b.label;
        el.className = b.primary ? 'primary' : b.danger ? 'danger' : '';
        el.onclick = b.run; row.appendChild(el);
      }
      clearTimeout(promptLeave); promptLeaving = false; box.classList.remove('out');
      box.hidden = false; box.style.animation = 'none'; void box.offsetWidth; box.style.animation = '';
    }
    let promptLeave = 0, promptLeaving = false;
    function hidePrompt() {
      const box = $('tripPrompt');
      if (box.hidden) return;
      box.dataset.key = '';
      if (promptLeaving) return;
      promptLeaving = true; box.classList.add('out');
      promptLeave = setTimeout(() => { promptLeaving = false; box.hidden = true; box.classList.remove('out'); }, 200);
    }

    function renderPrompt(members, req, now) {
      const me = P().me.id;
      if (u.confirmRemove) {
        const id = u.confirmRemove;
        return showPrompt('confirm:' + id, { title: `Remove ${nameOf(id)}?`, text: 'They leave the party and cannot rejoin it.',
          buttons: [{ label: 'Cancel', run: () => { u.confirmRemove = null; hidePrompt(); } }, { label: 'Remove', danger: true, run: () => removeMember(id) }] });
      }
      if (u.driftAsk && !req) {
        return showPrompt('drift', { title: "You're heading away", text: 'Move the meetup, or still meet at the same spot?',
          buttons: [{ label: 'Keep this spot', run: () => { u.driftAsk = false; hidePrompt(); } }, { label: 'Move the meetup', primary: true, run: askMove }] });
      }
      if (req) {
        const mine = req.by === me, names = req.waiting.map((m) => `${m.name}${T.isOnline(m, now) ? '' : ' (offline)'}`).join(', ');
        if (req.approved) return hidePrompt();                       // the loading screen says it, no card
        if (mine) { u.want = { title: 'Notifying friends', text: `Waiting for ${names}`, cancel: cancelMove }; return hidePrompt(); }
        if (req.why === 'removed' && req.waiting.some((m) => m.id === me)) {
          return showPrompt('vote:' + req.id, { title: `${req.who} was removed`, text: 'Carry on to the same spot, or relocate? It only moves if everyone agrees.',
            buttons: [{ label: 'Carry on', run: () => vote(req.id, false) }, { label: 'Relocate', primary: true, run: () => vote(req.id, true) }] });
        }
        if (req.waiting.some((m) => m.id === me)) {
          return showPrompt('vote:' + req.id, { title: req.why === 'left' ? `${req.who} didn't rejoin` : `${req.who} wants to move the meetup`,
            text: 'Move to a new spot? It only moves if everyone agrees.',
            buttons: [{ label: 'Keep this spot', run: () => vote(req.id, false) }, { label: 'Move', primary: true, run: () => vote(req.id, true) }] });
        }
        return showPrompt('wait:' + req.id, { title: 'Waiting for everyone', text: `Still to answer: ${names}` });
      }
      hidePrompt();
    }

    /* ---------------- navigation (turn banner + follow camera) ---------------- */
    function startNav() {
      if (u.nav) return;
      u.nav = true; u.follow = true; u.arrived = false;
      ctx.setNav(true);
      renderBanner(); follow(true);
    }
    function stopNav() {
      if (!u || !u.nav) return;
      u.nav = false; ctx.setNav(false);
      $('navBanner').hidden = true; $('navBar').hidden = true;
    }
    function follow(force) {
      const me = myRec();
      if (!u.nav || !me || me.lat == null || (!u.follow && !force)) return;
      const at = [me.lat, me.lon], zoom = Math.max(16, map.getZoom());
      if (force && map.flyTo) map.flyTo(at, zoom, { duration: 1.6 });      // starting or recentring: fly there
      else map.setView(at, zoom, { animate: true, duration: 0.8 });
    }
    function renderBanner() {
      if (!u.nav) return;
      const route = ctx.myRoute(), banner = $('navBanner'), bar = $('navBar');
      // the cards belong to driving to a locked spot: not while a relocation question or the moving screen is up, not from the moment
      // a new spot is decided until the vote is over and its result was acknowledged (OK, or the timer), and not before the first vote has ended
      const trip = P().trip, now = Date.now(), deciding = trip.status !== 'going' || !trip.spot || T.holding(trip) || !!u.want || u.confirmRemove || u.revealing
        || !!T.voteRound(P().list(), trip, now, P().code) || !!T.openRequest(P().list(), P().leftList(), trip, now);
      if (!route || deciding) { banner.hidden = true; bar.hidden = true; return; }
      const steps = ctx.directions(route), next = steps[1];
      const me = myRec(), spot = P().trip.spot;
      if (me && spot && me.lat != null && haversine(me.lat, me.lon, spot.lat, spot.lon) < 60) u.arrived = true;
      let big, small, arrow = 'up';
      if (u.arrived) { big = "You've arrived"; small = spot ? spot.name : ''; arrow = 'ping'; }
      else if (next) {
        big = `${next.turn} on ${next.name}`; small = `in ${fmtKm(steps[0].metres)}`;
        arrow = /left/.test(next.turn) ? 'left' : /right/.test(next.turn) ? 'turn-right' : /U-turn/.test(next.turn) ? 'uturn' : 'up';
      } else { big = 'Continue to the meetup'; small = fmtKm(route.metres); }
      banner.hidden = false; bar.hidden = false;
      if ($('navBig').textContent !== big) {
        $('navArrow').innerHTML = svg(arrow);
        banner.classList.remove('flip'); void banner.offsetWidth; banner.classList.add('flip');
      }
      $('navBig').textContent = big; $('navSmall').textContent = small;
      $('navEta').textContent = u.arrived ? 'Arrived' : fmtMin(route.seconds);
      $('navLeft').textContent = u.arrived ? '' : `${fmtKm(route.metres)} · arrive ${new Date(Date.now() + route.seconds * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      $('navRecenter').hidden = u.follow;
    }
    /** Called after routes were recalculated: update the banner, follow the camera, watch for drifting. */
    function onRoute() {
      if (!u || !P() || P().trip.status !== 'going') return;
      const me = myRec();
      if (me && me.lat != null) {
        const moved = !u.lastPos || haversine(u.lastPos[0], u.lastPos[1], me.lat, me.lon) > 40;
        const metres = ctx.roadMetres(me.id);
        if (moved && isFinite(metres)) {
          if (!u.drift) u.drift = T.driftTracker();
          u.lastPos = [me.lat, me.lon];
          if (T.stepDrift(u.drift, metres, !!ctx.byHand && ctx.byHand()) && !P().me.move) { u.driftAsk = true; if (navigator.vibrate) navigator.vibrate(200); }
          follow(false);
        }
      }
      sync();
    }

    $('profileCard').onclick = closeProfile;
    $('readyBtn').onclick = toggleReady;
    $('endTrip').onclick = endTrip;
    $('navStop').onclick = toggleReady;
    $('navRecenter').onclick = () => { u.follow = true; follow(true); renderBanner(); };
    map.on('dragstart', () => { if (u && u.nav) { u.follow = false; renderBanner(); } });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });

    return {
      attach() { u = fresh(); hidePrompt(); clearInterval(timer); timer = setInterval(sync, 1000); sync(); },
      detach() {
        stopNav(); u = null; clearInterval(timer); hidePrompt();
        $('tripCard').hidden = true; $('readyList').innerHTML = ''; $('profileCard').hidden = true;
      },
      sync, onRoute, profile,
      leading: () => !!(u && P() && isLeader()),
      going: () => !!(P() && P().trip.status === 'going'),
    };
  }

  root.JadwalTripUI = { create };
})(typeof window !== 'undefined' ? window : globalThis);
