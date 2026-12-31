process.on("uncaughtException",e=>{console.log("error",e.message,"| where:",e.where,"| at",String(e.query??"").slice(Number(e.position||1)-1).slice(0,120));process.exit(1)});
import fs from "fs"; import { PGlite } from "@electric-sql/pglite"; import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
const db=new PGlite({dataDir:process.argv[2],extensions:{pgcrypto}}); await db.waitReady; await db.exec("set timezone to 'America/Anchorage'");
for (const r of await db.exec(fs.readFileSync(0,"utf8"))) if(r.rows.length) console.log(r.rows.map(x=>JSON.stringify(x)).join("\n"));
await db.close();
