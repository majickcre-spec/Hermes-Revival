/* Karaoke Find must offer karaoke versions only */
const { isKaraokeVideo: k, karaokeRank: rk } = await import('../src/songpicks.js');
const yes = [["Adele - Someone Like You (Karaoke Version)", "Sing King"], ["Hallelujah - Leonard Cohen | Karaoke", "KaraFun Karaoke"], ["Perfect (Piano Instrumental with Lyrics)", "Sing2Piano"], ["Let It Be - Backing Track with lyrics", "x"], ["Song - Live (Karaoke)", "x"], ["Anything", "Sing King"]];
const no = [["Adele - Someone Like You (Official Music Video)", "Adele"], ["Someone Like You - Live at the Royal Albert Hall", "Adele"], ["Vocal coach REACTION to Adele", "x"], ["How To Sing Someone Like You - lesson", "x"], ["Someone Like You (cover)", "x"], ["Adele - Someone Like You", "AdeleVEVO"]];
const bad = [...yes.filter(([t, c]) => !k({ title: t, channel: c })).map((x) => "missed karaoke: " + x[0]), ...no.filter(([t, c]) => k({ title: t, channel: c })).map((x) => "let through: " + x[0])];
const order = [{ title: "Perfect - Ed Sheeran (Slowed Karaoke)", channel: "x" }, { title: "Perfect karaoke", channel: "x" }, { title: "Ed Sheeran - Perfect (Karaoke Version)", channel: "Sing King" }].sort((a, b) => rk(b) - rk(a));
if (order[0].channel !== "Sing King" || !/Slowed/.test(order[2].title)) bad.push("ranking: " + order.map((o) => o.title).join(" > "));
if (bad.length) { console.error("FAIL\n" + bad.join("\n")); process.exit(1); } console.log("PASS: karaoke-only filter"); process.exit(0);
