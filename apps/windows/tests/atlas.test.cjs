const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {types, dimensions} = require("../../../assets/abti-parallel.json");

test("all 16 personality combinations have artwork and a reciprocal match", () => {
  const codes = dimensions.order.reduce((prefixes, key) =>
    prefixes.flatMap(p => dimensions[key].letters.map(l => p+l)), [""]);
  assert.equal(codes.length, 16);
  assert.deepEqual(Object.keys(types).sort(), codes.sort());
  for (const code of codes) {
    const partner = types[code].match;
    assert.notEqual(partner, code);
    assert.equal(types[partner].match, code);
    const oldCode = code.replace("P","G");
    const renamed = types[code].name_zh !== require("../../../assets/abti.json").types[oldCode].name_zh;
    for (const kind of ["icon","scene"]) {
      const root = path.resolve(__dirname, "../../widget/assets/abti");
      const file = renamed && code !== "MFPO" ? path.join(root,"parallel",kind,"T-"+code+".png")
        : path.join(root,kind,"T-"+(renamed ? code : oldCode)+".png");
      assert.ok(fs.existsSync(file), file);
    }
  }
});

test("guide copy is localized and unique to each type", () => {
  for (const lang of ["zh","en"]) {
    for (const field of ["name","roast","story","match_line"]) {
      const texts = Object.values(types).map(t=>t[field+"_"+lang]?.trim());
      assert.ok(texts.every(Boolean), field+"_"+lang);
      if (field === "story") assert.ok(texts.every(t=>t.split("\n\n").length >= 2));
      assert.equal(new Set(texts).size,16,field+"_"+lang);
    }
  }
});
