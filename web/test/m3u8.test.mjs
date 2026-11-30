import test from "node:test";
import assert from "node:assert/strict";
import { parseMaster } from "../public/lib/m3u8.js";

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subtitles",NAME="English",URI="subtitles/en/playlist.m3u8",LANGUAGE="en"
#EXT-X-STREAM-INF:BANDWIDTH=1490563,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=852x480,FRAME-RATE=30.000
480p30/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9074083,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60.000,SUBTITLES="subtitles"
1080p60/playlist.m3u8
`;

test("master playlist: variants, best first, absolute urls", () => {
  const v = parseMaster(MASTER, "https://stream.kick.com/a/media/hls/master.m3u8");
  assert.deepEqual(v.map((x) => [x.label, x.height, x.bandwidth]), [["1080p60", 1080, 9074083], ["480p", 480, 1490563]]);
  assert.equal(v[1].url, "https://stream.kick.com/a/media/hls/480p30/playlist.m3u8");
});
