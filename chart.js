const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100',
                 '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
const DASHES = [undefined, [2, 3], [12, 3, 2, 3]];
const GRID_COLOR = '#e1e0d9';
const AXIS_COLOR = '#c3c2b7';
const LABEL_COLOR = '#898781';
// Different settings for webrtchacks posts optimized for small width.
const exportMode = new URLSearchParams(window.location.search).has('export');
const FONT = (exportMode ? 9 : 11) + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
const CHART_WIDTH = 627;
const CHART_HEIGHT = exportMode ? 800 : 500;
const HOVER_DISTANCE = 10;
const MAX_LABELS = 500;

function formatBitrate(value) {
    if (value >= 1e6) return +(value / 1e6).toFixed(2) + 'M';
    if (value >= 1e3) return +(value / 1e3).toFixed(1) + 'k';
    return String(+value.toFixed(1));
}

const SCALES = {
    bps: {label: 'bps', side: 3, tick: formatBitrate, format: value => Math.round(value) + 'bps'},
    percent: {label: '%', side: 1, tick: value => value + '%', format: value => value + '%'},
    seconds: {label: 'seconds', side: 1, tick: String, format: value => value.toFixed(3) + 's'},
};

function formatTime(timestampMs, withMs) {
    return new Date(timestampMs).toISOString().slice(11, withMs ? 23 : 19);
}

// uPlot wants one shared x array. Timestamps are repeated when a series has
// more than one point in the same millisecond.
function alignPoints(seriesList) {
    const counts = new Map();
    seriesList.forEach(series => {
        const own = new Map();
        series.data.forEach(({x}) => {
            own.set(x, (own.get(x) || 0) + 1);
            counts.set(x, Math.max(counts.get(x) || 0, own.get(x)));
        });
    });
    const xs = [];
    const firstRow = new Map();
    Array.from(counts.keys()).sort((a, b) => a - b).forEach(x => {
        firstRow.set(x, xs.length);
        for (let i = 0; i < counts.get(x); i++) xs.push(x);
    });
    const points = seriesList.map(series => {
        const column = new Array(xs.length).fill(null);
        series.data.forEach(point => {
            let row = firstRow.get(point.x);
            while (column[row]) row++;
            column[row] = point;
        });
        return column;
    });
    return {xs, points};
}

function drawLabels(chart, seriesList) {
    const {ctx, bbox} = chart;
    const boxes = [];
    ctx.save();
    ctx.font = FONT.replace(/^\d+/, size => size * devicePixelRatio);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#0b0b0b';
    const height = 12 * devicePixelRatio;
    seriesList.forEach((series, index) => {
        if (series.type !== 'scatter' || !chart.series[index + 1].show || series.data.length > MAX_LABELS) return;
        series.data.forEach(point => {
            if (point.name === undefined) return;
            const x = chart.valToPos(point.x, 'x', true);
            const y = chart.valToPos(point.y, series.scale, true) - 5 * devicePixelRatio;
            if (x < bbox.left || x > bbox.left + bbox.width) return;
            const width = ctx.measureText(point.name).width;
            const box = {left: x - width / 2, right: x + width / 2, top: y - height, bottom: y};
            if (boxes.some(b => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top)) return;
            boxes.push(box);
            ctx.fillText(point.name, x, y);
        });
    });
    ctx.restore();
}

function tooltipPlugin(seriesList, points) {
    let tooltip;
    const addLine = (text, className) => {
        const line = document.createElement('div');
        line.textContent = text;
        if (className) line.className = className;
        tooltip.appendChild(line);
        return line;
    };
    return {
        hooks: {
            init: chart => {
                tooltip = document.createElement('div');
                tooltip.className = 'chart-tooltip';
                chart.over.appendChild(tooltip);
            },
            setCursor: chart => {
                const {idxs, left, top} = chart.cursor;
                const xs = chart.data[0];
                tooltip.replaceChildren();
                tooltip.style.display = 'none';
                if (left < 0 || top < 0) return;
                seriesList.forEach((series, index) => {
                    let row = idxs[index + 1];
                    if (row == null || !chart.series[index + 1].show) return;
                    const x = xs[row];
                    while (row > 0 && xs[row - 1] === x) row--;
                    const marker = document.createElement('span');
                    marker.className = 'marker';
                    marker.style.background = PALETTE[index % PALETTE.length];
                    addLine(formatTime(x, true) + ' ' + series.name, 'name').prepend(marker);
                    for (; xs[row] === x && points[index][row]; row++) {
                        const point = points[index][row];
                        const lines = series.tooltip ? series.tooltip(point) : [SCALES[series.scale].format(point.y)];
                        lines.forEach(line => addLine(line));
                    }
                });
                if (!tooltip.hasChildNodes()) return;
                tooltip.style.display = 'block';
                // Flip to the other side of the cursor near the right/bottom edge.
                const flipX = left + tooltip.offsetWidth + 20 > chart.over.clientWidth;
                const flipY = top + tooltip.offsetHeight + 20 > chart.over.clientHeight;
                tooltip.style.left = (flipX ? left - tooltip.offsetWidth - 12 : left + 12) + 'px';
                tooltip.style.top = (flipY ? Math.max(0, top - tooltip.offsetHeight - 12) : top + 12) + 'px';
            },
        },
    };
}

// Draws a list of {name, data, scale, type, step, dash, tooltip} with data
// being a list of {x: timestamp in milliseconds, y, name}.
function drawChart(allSeries) {
    const container = document.getElementById('container');
    const resetButton = document.getElementById('reset-zoom');
    if (exportMode) {
        container.classList.add('export');
        container.style.width = CHART_WIDTH + 'px';
    }
    const seriesList = allSeries.filter(series => series.data.length > 0);
    const {xs, points} = alignPoints(seriesList);
    const usedScales = Object.keys(SCALES).filter(scale => {
        return scale === 'bps' || seriesList.some(series => series.scale === scale);
    });
    // Used when zoomed in between two points of a line.
    const maxima = {};
    seriesList.forEach(({scale, data}) => {
        maxima[scale] = data.reduce((max, point) => Math.max(max, point.y), maxima[scale] || 0);
    });
    const range = scale => (chart, min, max) => [0, ((max == null ? maxima[scale] : max) || 1) * 1.05];
    const axisStyle = {
        stroke: LABEL_COLOR,
        font: FONT,
        labelFont: FONT,
        ticks: {stroke: AXIS_COLOR},
    };

    const chart = new uPlot({
        width: container.clientWidth,
        height: CHART_HEIGHT,
        ms: 1,
        scales: {
            x: {time: true},
            bps: {range: range('bps')},
            percent: {range: [0, 100]},
            seconds: {range: range('seconds')},
        },
        axes: [{
            ...axisStyle,
            grid: {stroke: GRID_COLOR, width: 1},
            values: (chart, splits, axisIndex, space, increment) => splits.map(x => formatTime(x, increment < 1000)),
            space: 80,
        }, ...usedScales.map(scale => ({
            ...axisStyle,
            scale,
            side: SCALES[scale].side,
            label: SCALES[scale].label,
            grid: {show: scale === 'bps', stroke: GRID_COLOR, width: 1},
            values: (chart, splits) => splits.map(value => SCALES[scale].tick(value)),
        }))],
        series: [{}, ...seriesList.map((series, index) => {
            const color = PALETTE[index % PALETTE.length];
            const scatter = series.type === 'scatter';
            return {
                label: series.name,
                scale: series.scale,
                stroke: color,
                width: 2,
                dash: series.dash || DASHES[Math.floor(index / PALETTE.length) % DASHES.length],
                spanGaps: true,
                paths: scatter ? () => null : series.step ? uPlot.paths.stepped({align: 1}) : undefined,
                points: {show: scatter || series.data.length < 100, size: scatter ? 7 : 5, fill: color},
            };
        })],
        legend: {live: false},
        cursor: {
            drag: {x: true, y: false},
            // Snap each series to its own closest point near the cursor.
            dataIdx: (chart, seriesIndex, closest, x) => {
                if (seriesIndex === 0) return closest;
                const column = chart.data[seriesIndex];
                const {min, max} = chart.scales.x;
                const limit = HOVER_DISTANCE * (max - min) / chart.over.clientWidth;
                let best = null;
                let bestDistance = limit;
                for (const step of [-1, 1]) {
                    for (let i = closest; i >= 0 && i < xs.length; i += step) {
                        const distance = Math.abs(xs[i] - x);
                        if (distance > limit) break;
                        if (column[i] == null) continue;
                        if (distance <= bestDistance) {
                            best = i;
                            bestDistance = distance;
                        }
                        break;
                    }
                }
                return best;
            },
        },
        plugins: [tooltipPlugin(seriesList, points)],
        hooks: {
            draw: [chart => drawLabels(chart, seriesList)],
            setScale: [(chart, key) => {
                if (key !== 'x') return;
                const {min, max} = chart.scales.x;
                resetButton.style.display = min > xs[0] || max < xs[xs.length - 1] ? '' : 'none';
            }],
        },
    }, [xs, ...points.map(column => column.map(point => point && point.y))], container);
    // uPlot ships the inline legend style but never applies the class itself.
    chart.root.querySelector('.u-legend').classList.add('u-inline');

    resetButton.onclick = () => chart.setScale('x', {min: xs[0], max: xs[xs.length - 1]});
    const toggle = document.getElementById('toggle');
    toggle.onchange = () => {
        chart.batch(() => {
            seriesList.forEach((_, index) => chart.setSeries(index + 1, {show: !toggle.checked}));
        });
    };
    toggle.disabled = false;
    if (!exportMode) {
        window.addEventListener('resize', () => {
            chart.setSize({width: container.clientWidth, height: CHART_HEIGHT});
        });
    }
}
