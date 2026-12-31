import fs from "fs"; import path from "path";
import { PGlite } from "@electric-sql/pglite"; import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
const [,, src, out, ...dirs] = process.argv;
fs.rmSync(out,{recursive:true,force:true});
const db = new PGlite({ dataDir: out, loadDataDir: new Blob([fs.readFileSync(src)]), extensions:{pgcrypto} });
await db.waitReady; await db.exec("set timezone to 'America/Anchorage'");
for (const d of dirs) {
  if (d.endsWith(".sql")) { await db.exec(fs.readFileSync(d,"utf8")); console.log("ran", d); continue; }
  const done = new Set((await db.query("select name from local_meta.migrations")).rows.map(r=>r.name));
  const counts = async()=>{ const t=(await db.query("select tablename from pg_tables where schemaname='public' order by 1")).rows; const o={}; for(const {tablename:n} of t) o[n]=(await db.query(`select count(*)::int c from public."${n}"`)).rows[0].c; return o; };
  const before = await counts();
  for (const f of fs.readdirSync(d).filter(f=>f.endsWith(".sql")).sort()) { if(done.has(f)) continue; const t=Date.now();
    try { await db.transaction(async tx=>{ await tx.exec(fs.readFileSync(path.join(d,f),"utf8")); await tx.query("insert into local_meta.migrations (name) values ($1)",[f]); }); } catch(e){ console.log("FAILED",f,e.message,e.where??""); process.exit(1);} 
    console.log("ok",f,Date.now()-t+"ms"); }
  const after = await counts();
  console.log("changed counts", Object.entries(after).filter(([k,v])=>before[k]!==undefined&&before[k]!==v), "new tables", Object.keys(after).filter(k=>!(k in before)), "lost", Object.keys(before).filter(k=>!(k in after)));
  if (process.env.SHOW) console.log("nonzero", JSON.stringify(Object.fromEntries(Object.entries(after).filter(([,v])=>v))));
}
await db.close();
