// Fixed scale: 200 percentage points of travel per second = one full
// out-and-back stroke. A centered one-second window smooths the display.
export function intensityTimeline(actions, durationMs) {
  if (!actions?.length || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const distance = new Float64Array(actions.length);
  for (let i = 1; i < actions.length; i++) {
    distance[i] = distance[i - 1] + Math.abs(actions[i].pos - actions[i - 1].pos);
  }
  function travelledAt(time) {
    time = Math.max(0, Math.min(durationMs, time));
    const index = upperBound(actions, time, action => action.at) - 1;
    if (index < 0) return 0;
    if (index === actions.length - 1) return distance[index];
    const fraction = (time - actions[index].at) / (actions[index + 1].at - actions[index].at);
    return distance[index] + fraction * (distance[index + 1] - distance[index]);
  }
  // The moving average is piecewise linear. Its corners occur half a second
  // before/after each velocity change, including video boundaries. Keeping all
  // corners lets a narrow pixel retain brief peaks even in a long video.
  const corners = [0, durationMs];
  for (const time of [0, durationMs, ...actions.map(action => action.at)]) {
    for (const corner of [time - 500, time + 500]) {
      if (corner > 0 && corner < durationMs) corners.push(corner);
    }
  }
  const times = [...new Set(corners)].sort((a, b) => a - b);
  const values = times.map(time => (travelledAt(time + 500) - travelledAt(time - 500)) / 200);
  return { times, values, durationMs };
}

function upperBound(items, value, key = item => item) {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (key(items[mid]) <= value) low = mid + 1; else high = mid;
  }
  return low;
}

export function intensityAt(timeline, timeMs) {
  if (!timeline) return 0;
  const { times, values } = timeline;
  const index = upperBound(times, timeMs) - 1;
  if (index < 0) return values[0];
  if (index === times.length - 1) return values[index];
  const fraction = (timeMs - times[index]) / (times[index + 1] - times[index]);
  return values[index] + fraction * (values[index + 1] - values[index]);
}

export function intensityPeaks(timeline, columns) {
  if (!timeline || !Number.isInteger(columns) || columns < 1) return [];
  const peaks = new Float64Array(columns);
  let corner = 0, left = intensityAt(timeline, 0);
  for (let x = 0; x < columns; x++) {
    const end = (x + 1) * timeline.durationMs / columns;
    const right = intensityAt(timeline, end);
    let peak = Math.max(left, right);
    while (corner < timeline.times.length && timeline.times[corner] <= end) {
      peak = Math.max(peak, timeline.values[corner++]);
    }
    peaks[x] = peak; left = right;
  }
  return peaks;
}

export function intensityColor(value) {
  const stops = [[65, 139, 245], [64, 197, 130], [246, 208, 69], [240, 72, 67]];
  const scaled = Math.max(0, Math.min(1, value)) * 3;
  const index = Math.min(2, Math.floor(scaled)), fraction = scaled - index;
  const rgb = stops[index].map((channel, i) => Math.round(channel + fraction * (stops[index + 1][i] - channel)));
  return `rgb(${rgb.join(', ')})`;
}
