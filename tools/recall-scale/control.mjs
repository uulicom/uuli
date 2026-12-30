// Isolate the effect of insertion order at identical scale. Only synthetic trial data.
import { root, m, q, log } from './db.mjs';
if ((await q('select count(*) n from passages'))[0].n != 100000)
  throw Error('Only run on a separate 100k control');
const mode = process.argv[3];
if (!['mixed', 'late', 'early'].includes(mode)) throw Error('Invalid mode');
const order =
  mode === 'mixed'
    ? 'md5(id)'
    : mode === 'late'
      ? "(id like 'b%') desc,ctid"
      : "(id like 'b%'),ctid";
await m.db
  .exec(`create temporary table shuffled as select id,source,kind,item,text,at,embedding from passages order by ${order};
truncate passages;
insert into passages(id,source,kind,item,text,at,embedding) select * from shuffled;
analyze passages`);
log('incremental', mode);
await m.close();
