// Lectura del archivo de evento RaceResult (.ses = base SQLite) en el propio dispositivo.
// Solo se extraen los datos necesarios para el timing manual (sin emails ni datos de pago).

let SQLPromise = null;
function loadSql() {
  if (!SQLPromise) {
    SQLPromise = window.initSqlJs({ locateFile: f => `vendor/sqljs/${f}` });
  }
  return SQLPromise;
}

function rows(db, sql) {
  const out = [];
  let st;
  try { st = db.prepare(sql); } catch (e) { return out; }
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
}

export async function parseSes(arrayBuffer, fileName = '') {
  const SQL = await loadSql();
  const db = new SQL.Database(new Uint8Array(arrayBuffer));
  try {
    const settings = {};
    for (const r of rows(db, 'SELECT Name, Value FROM settings')) {
      if (!(r.Name in settings)) settings[r.Name] = r.Value;
    }
    const timingPoints = rows(db, 'SELECT Name, Color, Position, OrderPos, Type FROM timingpoints ORDER BY OrderPos')
      .map(r => ({ name: r.Name, color: r.Color || '#cccccc', position: r.Position || '', order: r.OrderPos }));
    if (!timingPoints.length) throw new Error('El archivo no contiene Timing Points.');

    const contests = rows(db, 'SELECT ID, Name, NameShort, Start, Day, Length, LengthUnit, TimeDifference, FinishTimeLimit FROM contests ORDER BY OrderPos, ID')
      .map(r => ({
        id: r.ID, name: r.Name, short: r.NameShort || '', day: r.Day || 1,
        start: (r.Start || 0) / 10000,               // segundos desde 00:00 del día de salida
        startEvent: (r.TimeDifference || 0) / 10000, // segundos desde 00:00 de Eventdate
        limit: (r.FinishTimeLimit || 0) / 10000,
        length: (r.Length || 0) / 10000, unit: r.LengthUnit || 'km'
      }));

    const splits = rows(db, 'SELECT ID, Contest, SplitType, Name, TimingPoint, Distance, OrderPos FROM splits ORDER BY Contest, OrderPos')
      .map(r => ({ id: r.ID, contest: r.Contest, type: r.SplitType, name: r.Name, tp: r.TimingPoint, distance: (r.Distance || 0) / 10000, order: r.OrderPos }));

    const participants = rows(db, `SELECT Bib, Firstname, Lastname, Sex, Nation, Club, Contest, Status, CellPhone, Phone, AgeGroup1 FROM participants WHERE Bib > 0 ORDER BY Bib`)
      .map(r => ({
        bib: r.Bib, first: r.Firstname || '', last: r.Lastname || '', sex: r.Sex || '', nation: r.Nation || '',
        club: r.Club || '', contest: r.Contest, status: r.Status || 0, phone: r.CellPhone || r.Phone || ''
      }));

    const pidRow = rows(db, "SELECT ActivationEventID AS e FROM participants WHERE ActivationEventID <> '' LIMIT 1")[0];
    const m = /_?(\d{5,7})/.exec(fileName);

    return {
      source: fileName,
      loadedAt: Date.now(),
      eventId: (pidRow && pidRow.e) || '',
      name: settings.Eventname || fileName.replace(/\.ses$/i, ''),
      date: (settings.Eventdate || new Date().toISOString().slice(0, 10)).slice(0, 10),
      date2: (settings.EventDate2 || '').slice(0, 10),
      tz: settings.EventTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      location: settings.EventLocation || '',
      timer: settings.PortalTimerName || '',
      timingPoints, contests, splits, participants,
      _fileEventIdHint: m ? m[1] : ''
    };
  } finally {
    db.close();
  }
}

/** Paquete ligero (JSON) para repartir a otros dispositivos sin el .ses completo. */
export function eventToPackage(ev) {
  return JSON.stringify({ format: 'yourlaps-event', version: 1, ...ev });
}
export function packageToEvent(text) {
  const o = JSON.parse(text);
  if (o.format !== 'yourlaps-event') throw new Error('No es un paquete de evento YourLaps.');
  delete o.format; delete o.version;
  return o;
}
