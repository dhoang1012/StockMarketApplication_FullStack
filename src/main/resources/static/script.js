const element = id => document.getElementById(id);
const formatRate = rate => rate.toLocaleString(undefined, { maximumSignificantDigits: 8 });
let history;
let chart;
let ratesRequest;
let forecastRequest;

async function request(path, signal) {
    const response = await fetch(path, { signal });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.message || 'The request failed. Please try again.');
    }
    return data;
}

async function loadCurrencyOptions() {
    const currencies = await request('/api/currencies').catch(() => []);
    if (!Array.isArray(currencies) || currencies.length === 0) {
        element('currencyStatus').textContent =
            'The full currency list is unavailable. Refresh the page to try again.';
        return;
    }

    for (const id of ['base', 'quote']) {
        const select = element(id);
        const selected = select.value;
        const options = currencies.map(({ code, name }) => new Option(code + ' — ' + name, code));
        select.replaceChildren(...options);
        if (options.some(option => option.value === selected)) select.value = selected;
    }
    element('currencyStatus').textContent = currencies.length + ' currencies available.';
}

function drawChart(predictions = []) {
    if (typeof Chart === 'undefined') {
        element('chartContainer').hidden = true;
        element('chartStatus').hidden = false;
        element('chartStatus').textContent = 'The chart library could not load. Rates and forecasts are still available.';
        return;
    }

    const observed = history.rates.map(row => ({ x: Date.parse(row.date), y: row.rate }));
    const forecast = predictions.map(row => ({ x: Date.parse(row.date), y: row.rate }));
    chart?.destroy();
    chart = new Chart(element('rateChart'), {
        type: 'line',
        data: {
            datasets: [
                { label: 'Historical rate', data: observed, borderColor: '#49ddb0', pointRadius: 0 },
                {
                    label: 'Forecast rate',
                    data: forecast.length ? [observed.at(-1), ...forecast] : [],
                    borderColor: '#aabdff',
                    borderDash: [6, 4]
                }
            ]
        },
        options: {
            maintainAspectRatio: false,
            plugins: { legend: { labels: { color: '#d8e6f8' } } },
            scales: {
                x: {
                    type: 'linear',
                    ticks: {
                        color: '#a7b8ce',
                        callback: value => new Date(value).toISOString().slice(0, 10),
                        maxTicksLimit: 7
                    }
                },
                y: {
                    title: { display: true, text: history.quote + ' per ' + history.base, color: '#a7b8ce' },
                    ticks: { color: '#a7b8ce' }
                }
            },
            interaction: { mode: 'nearest', intersect: false }
        }
    });
}

async function loadRates(event) {
    event.preventDefault();
    const base = element('base').value.toUpperCase();
    const quote = element('quote').value.toUpperCase();

    ratesRequest?.abort();
    forecastRequest?.abort();
    element('history').hidden = true;
    element('forecast').hidden = true;
    element('results').hidden = true;

    if (base === quote) {
        element('status').textContent = 'Choose two different currencies.';
        return;
    }

    const controller = new AbortController();
    ratesRequest = controller;
    element('status').textContent = 'Loading ' + base + ' → ' + quote + ' rates…';
    try {
        const data = await request('/api/rates/' + base + '/' + quote, controller.signal);
        if (controller.signal.aborted) return;
        history = data;
        const latest = history.rates.at(-1);
        element('latestRate').textContent = '1 ' + base + ' = ' + formatRate(latest.rate) + ' ' + quote;
        element('historySummary').textContent = history.rates.length + ' observations through ' + latest.date;
        element('history').hidden = false;
        element('forecast').hidden = false;
        element('forecastStatus').textContent = '';
        element('predict').disabled = false;
        element('status').textContent = 'Loaded ' + base + ' → ' + quote + '.';
        drawChart();
    } catch (error) {
        if (!controller.signal.aborted) element('status').textContent = error.message;
    }
}

async function loadForecast(event) {
    event.preventDefault();
    const controller = new AbortController();
    forecastRequest = controller;
    const { base, quote } = history;
    element('predict').disabled = true;
    element('results').hidden = true;
    element('forecastStatus').textContent = 'Generating forecast…';
    drawChart();

    try {
        const days = element('days').value;
        const result = await request('/api/forecast/' + base + '/' + quote + '?days=' + days, controller.signal);
        if (controller.signal.aborted) return;

        const backtest = result.backtest;
        element('backtestMetrics').hidden = backtest.windows === 0;
        if (backtest.windows > 0) {
            element('backtestSummary').textContent =
                backtest.windows + ' historical windows of ' + days + ' days, with ' +
                backtest.observations + ' published rates scored. Errors are in ' + quote + ' per ' + base + '.';
            element('modelError').textContent = formatRate(backtest.modelMAE);
            element('baselineError').textContent = formatRate(backtest.baselineMAE);
            element('modelWins').textContent = backtest.modelWins + ' of ' + backtest.windows;
        } else {
            element('backtestSummary').textContent = 'There is not enough history to backtest this forecast length.';
        }
        element('rateColumn').textContent = quote + ' per ' + base;
        const rows = result.predictions.map(({ date, rate }) => {
            const row = document.createElement('tr');
            row.insertCell().textContent = date;
            row.insertCell().textContent = formatRate(rate);
            return row;
        });
        element('predictions').replaceChildren(...rows);
        element('results').hidden = false;
        element('forecastStatus').textContent = '';
        drawChart(result.predictions);
    } catch (error) {
        if (!controller.signal.aborted) element('forecastStatus').textContent = error.message;
    } finally {
        if (!controller.signal.aborted) element('predict').disabled = false;
    }
}

element('pairForm').addEventListener('submit', loadRates);
element('forecastForm').addEventListener('submit', loadForecast);
element('swap').addEventListener('click', () => {
    const base = element('base');
    const quote = element('quote');
    [base.value, quote.value] = [quote.value, base.value];
    element('pairForm').requestSubmit();
});
loadCurrencyOptions();
