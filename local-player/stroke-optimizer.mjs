// The installed firmware makes a separate motion profile for each target.
// Keep whole-stroke endpoints instead of making it stop at each easing sample.
export function optimizeStrokes(points) {
  if (!points) return null;
  if (points.length < 3) return points.map(point => ({ ...point }));
  const kept = new Uint8Array(points.length);
  kept[0] = kept[points.length - 1] = 1;
  let direction = 0, extreme = 0;
  for (let i = 1; i < points.length; i++) {
    if (!direction) {
      const difference = points[i].pos - points[0].pos;
      if (Math.abs(difference) >= 3) { direction = Math.sign(difference); extreme = i; }
      continue;
    }
    const advance = direction * (points[i].pos - points[extreme].pos);
    if (advance > 0) extreme = i;
    else if (advance <= -3) {
      kept[extreme] = 1;
      direction = -direction; extreme = i;
    }
  }
  kept[extreme] = 1;
  // Preserve sustained holds everywhere, including before the first stroke
  // and partway along a stroke, rather than only at direction reversals.
  for (let first = 0; first < points.length;) {
    let last = first;
    while (last + 1 < points.length && points[last + 1].pos === points[first].pos) last++;
    if (points[last].at - points[first].at >= 150) kept[first] = kept[last] = 1;
    first = last + 1;
  }
  const result = [];
  for (let i = 0; i < points.length; i++) {
    if (!kept[i]) continue;
    const point = { ...points[i] };
    if (result.length >= 2 && result.at(-2).pos === point.pos && result.at(-1).pos === point.pos) {
      result[result.length - 1] = point;
    } else result.push(point);
  }
  return result;
}
