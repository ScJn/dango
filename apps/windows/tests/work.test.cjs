const test = require("node:test");
const assert = require("node:assert/strict");
const {workStats} = require("../ui/work-stats.js");
const {parallelStats} = require("../ui/parallel.js");

function task(spans, opts = {}) {
  return { start: spans[0][0], area:"quant", project:"F2", indexed:true,
    skills:{swe:3, quant:1}, original:{writer:100, data:5}, inputs:[], spans, ...opts };
}
const sessions = [
  { key:1, tasks:[task([[-2,5],[8,10]], {inputs:[[0,"first"],[1,"follow"],[11,"follow"]]}),
    task([[4,7],[9,12]], {area:"swe", inputs:[[7,"unknown"]]})] },
  { key:2, tasks:[task([[1,7]], {project:"F5", inputs:[[4,"auto"]], automated:true})] },
];

test("deduplicate overlapping turns and allocate the same total across all views", () => {
  const a = workStats(sessions,0,10);
  assert.equal(a.total,15);
  assert.equal(a.active,9);
  assert.equal(a.peak,2);
  assert.equal(a.turns,3);
  assert.equal(a.groups.area.get("quant").ms,13);
  assert.equal(a.groups.skills.get("swe").ms,11.25);
  for (const g of Object.values(a.groups)) {
    assert.ok(Math.abs([...g.values()].reduce((total,r)=>total+r.ms,0)-a.total) < 1e-8);
  }
});

test("unconfirmed and scheduled messages cannot raise human counts", () => {
  const a = workStats(sessions,0,10);
  assert.equal(a.inputs.length,2);
  assert.deepEqual(a.counts,{first:1,follow:1,auto:1,unknown:1});
  assert.equal(a.automated,1);
  assert.equal(workStats(sessions,2,10).inputs.length,0);
});

test("AI assigns topics only. Time comes from scoped, de-duplicated spans", () => {
  const sessions = [
    {key:1,tasks:[task([[0,10]],{ref:"a"}),task([[8,14]],{ref:"b"})]},
    {key:2,tasks:[task([[0,6]],{ref:"c",project:"F5"})]},
  ];
  const labels={a:"交易日历补录",c:"交易日历补录"};
  const a=workStats(sessions,0,14,"",labels);
  assert.equal(a.groups.topic.get("t:交易日历补录").ms,16);
  assert.equal(a.groups.topic.get("pending").ms,4);
  assert.equal(a.total,20);
  const f=workStats(sessions,5,13,"F2",labels);
  assert.equal(f.total,8);
  assert.equal(f.groups.topic.get("pending").ms,3);
  assert.equal(f.groups.topic.get("t:交易日历补录").ms,5);
  assert.equal(f.tasks.length,2);
  assert.equal("manual" in f,false);
  assert.equal("ratio" in f,false);
});

test("gaps, nested spans, and turns without indexed data preserve the parallel view", () => {
  const tasks = [task([[1,3],[9,10],[16,20]]),task([[2,4],[6,9],[10,13]]),
    task([[4,6],[13,16]],{indexed:false,skills:{},original:{}})];
  const a = workStats([{key:1,tasks}],0,21);
  assert.equal(a.total,parallelStats([{spans:[[1,20]]}],0,21).total);
  assert.equal(a.indexed,2);
  assert.equal(a.groups.skills.get("other").ms,5);
  assert.equal(a.peak,1);
});

test("parent topics combine related items while preserving project and time filters", () => {
  const sessions = [
    {key:1, tasks:[task([[0,7]],{ref:"a"}),task([[5,12]],{ref:"b"})]},
    {key:2, tasks:[task([[4,10]],{ref:"c",project:"F5"})]}
  ];
  const labels={a:"接口修复",b:"接口回归",c:"接口修复"};
  const parents={"接口修复":"快照接口升级","接口回归":"快照接口升级"};
  const all=workStats(sessions,0,12,"",labels,parents);
  const group=all.groups.topic.get("t:快照接口升级");
  assert.equal(all.itemCount,2);
  assert.equal(all.groups.topic.size,1);
  assert.equal(group.ms,all.total);
  assert.deepEqual(group.items.map(i=>i.ms),[13,5]);
  assert.equal(group.tasks.length,3);
  const part=workStats(sessions,2,10,"F2",labels,parents);
  assert.equal(part.groups.topic.get("t:快照接口升级").ms,8);
  assert.equal(part.active,8);
});

test("at most 15 rows even before AI runs, without hiding time or dropping items", () => {
  for(const count of [0,1,13,14,15,16,46]) for(const pending of [0,1]) {
    const labels={}, tasks=[];
    for(let i=0;i<count+pending;i++) {
      if(i<count)labels[i]="分类 "+i;
      tasks.push(task([[i,i+1]],{ref:String(i)}));
    }
    const a=workStats([{key:1,tasks}],0,60,"",labels,{});
    const groups=[...a.groups.topic.values()];
    assert.equal(groups.length,Math.min(count+pending,15));
    assert.equal(a.itemCount,count);
    assert.equal(groups.reduce((n,g)=>n+g.ms,0),a.total);
    assert.equal(new Set(groups.flatMap(g=>g.tasks.map(t=>t.ref))).size,count+pending);
    assert.equal(groups.flatMap(g=>g.items || []).length,count);
  }
});
const {roleWindow} = require("../ui/work-stats.js");
function dashboard(tasks) {
  const period = {from:0,turns:tasks.length,
    dims:[{id:"parallel",...require("../../../assets/abti-parallel.json").dimensions.parallel}],
    variants:{S:{code:"MBSL"},P:{code:"MBPL"}}};
  return {boss:{windows:{1:{...period,from:90},7:period,30:{...period,from:-10}}},
    parallel:{sessions:[{key:1,tasks,spans:[[0,100]]}]}};
}
test("job shares use completed human effort regardless of AI duration and rates",()=>{
  const m = dashboard([
    task([[-10,1]],{end:1,human_minutes:60}),
    task([[1,80]],{area:"fin",end:80,human_minutes:20}),
    task([[80,90]],{area:"other",end:90,human_minutes:10}),
    task([[90,100]],{area:"swe",end:100,human_minutes:10}),
    task([[1,110]],{area:"qa",human_minutes:900}),
  ]);
  const week = roleWindow(m,7,100);
  assert.ok(!("finance" in week));
  assert.equal(week.crew[0].id,"quant");
  assert.equal(week.crew[0].share,.6);
  assert.equal(week.crew.find(r=>r.id==="fin").share,.2);
  assert.equal(week.total,100*60000);
  assert.equal(week.code,"MBSL");
  assert.equal(roleWindow(m,1,100).total,20*60000);
  assert.equal(roleWindow(m,1,100).code,"MBSL");
  assert.equal(roleWindow(m,7,99).code,"MBSL");
  assert.equal(roleWindow(m,1,89).crew.length,0);
});
test("estimated effort includes completed turns without spans and ignores unfinished turns",()=>{
  const m = dashboard([
    task([[0,5]],{spans:[],end:5,human_minutes:12}),
    task([[1,5]],{end:5,human_minutes:0}),
    task([[1,6]],{end:6,original:{writer:5,data:3}}),
    task([[0,8]],{end:null}),
  ]);
  const b = roleWindow(m,7,10);
  assert.equal(b.total,20*60000);
  assert.equal(b.crew[0].tasks.length,2);
  assert.equal(b.crew[0].tasks.reduce((n,t)=>n+t.ms,0),b.total);
  assert.equal(workStats(m.parallel.sessions,0,10).total,8);
});

test("parallel personality uses the chart's active time, including the exact 20% boundary",()=>{
  const m = dashboard([task([[0,100]],{end:80,human_minutes:60})]);
  const lanes = m.parallel.sessions;
  lanes.push({key:2,spans:[[0,19]],tasks:[]});
  assert.equal(roleWindow(m,7,100).code,"MBSL");
  lanes[1].spans=[[0,20]];
  lanes.push({key:3,spans:[[3,12]],tasks:[]});
  const b=roleWindow(m,7,100);
  assert.equal(b.code,"MBPL");
  assert.equal(b.dims[0].pct,.2);
  assert.deepEqual(b.dims[0].values,[80,20]);
  assert.equal(b.crew[0].share,1);
  assert.equal(roleWindow(m,1,100).code,"MBSL");
  assert.equal(roleWindow(m,30,40).code,"MBPL");
  assert.equal(roleWindow(m,7,0).code,null);
  m.boss.windows[7].turns=0;
  assert.equal(roleWindow(m,7,100).code,null);
});
