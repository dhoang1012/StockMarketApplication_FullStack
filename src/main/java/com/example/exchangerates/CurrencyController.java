package com.example.exchangerates;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.http.ResponseEntity;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@RestController
public class CurrencyController {
    private static final String API = "https://api.frankfurter.dev/v2";
    private static final int TRAINING_WINDOW = 30;
    private static final Duration CACHE_AGE = Duration.ofMinutes(20);
    private final HttpClient client = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8)).build();
    private final ObjectMapper json = new ObjectMapper();
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();

    private record Cached(long time, JsonNode data) {}
    public record Currency(String code, String name) {}
    public record Rate(String date, double rate) {}
    public record RateHistory(String base, String quote, List<Rate> rates) {}
    public record Forecast(String date, double rate) {}
    public record Backtest(int windows, int observations, double modelMAE,
                           double baselineMAE, int modelWins) {}
    public record ForecastResult(List<Forecast> predictions, Backtest backtest) {}

    private String code(String raw) {
        String upper = raw.toUpperCase(java.util.Locale.ROOT);
        if (!upper.matches("[A-Z]{3}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid currency code.");
        }
        return upper;
    }

    private JsonNode get(String path) {
        Cached existing = cache.get(path);
        if (existing != null && System.currentTimeMillis() - existing.time() < CACHE_AGE.toMillis()) {
            return existing.data();
        }
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(API + path))
                    .timeout(Duration.ofSeconds(15)).header("Accept", "application/json").GET().build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                        "Exchange-rate provider returned HTTP " + response.statusCode() + ".");
            }
            JsonNode body = json.readTree(response.body());
            cache.put(path, new Cached(System.currentTimeMillis(), body));
            return body;
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                    "Cannot read data from the exchange-rate provider.", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "Exchange-rate request was interrupted.", e);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid request parameters.", e);
        }
    }

    @GetMapping("/api/currencies")
    public List<Currency> currencies() {
        JsonNode data = get("/currencies");
        if (!data.isArray()) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Invalid currency list.");
        List<Currency> currencies = new ArrayList<>();
        for (JsonNode item : data) {
            String c = item.path("iso_code").asText(item.path("code").asText(""));
            if (c.matches("[A-Z]{3}")) currencies.add(new Currency(c, item.path("name").asText(c)));
        }
        currencies.sort(Comparator.comparing(Currency::code));
        return currencies;
    }

    @GetMapping("/api/rates/{base}/{quote}")
    public RateHistory rates(@PathVariable String base, @PathVariable String quote) {
        String b = code(base), q = code(quote);
        if (b.equals(q)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose different currencies.");
        LocalDate from = LocalDate.now(java.time.ZoneOffset.UTC).minusDays(420);
        String path = "/rates?from=" + from + "&base=" + b + "&quotes=" + q;
        JsonNode data = get(path);
        if (!data.isArray()) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Invalid exchange-rate history.");
        Map<String, Double> unique = new LinkedHashMap<>();
        for (JsonNode row : data) {
            if (!q.equalsIgnoreCase(row.path("quote").asText())) continue;
            String date = row.path("date").asText("");
            double value = row.path("rate").asDouble(Double.NaN);
            if (date.matches("\\d{4}-\\d{2}-\\d{2}") && Double.isFinite(value) && value > 0) {
                unique.put(date, value);
            }
        }
        List<Rate> result = unique.entrySet().stream()
                .sorted(Map.Entry.comparingByKey())
                .map(e -> new Rate(e.getKey(), e.getValue())).toList();
        if (result.size() < TRAINING_WINDOW + 1) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                    "Not enough published rate history for this currency pair.");
        }
        return new RateHistory(b, q, result);
    }

    // Ordinary least squares on calendar-day positions, not on array indexes.
    private static double[] fit(List<Rate> history, int end) {
        int start = end - TRAINING_WINDOW;
        LocalDate origin = LocalDate.parse(history.get(start).date());
        double sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (int i = start; i < end; i++) {
            double x = ChronoUnit.DAYS.between(origin, LocalDate.parse(history.get(i).date()));
            double y = history.get(i).rate();
            sx += x; sy += y; sxx += x * x; sxy += x * y;
        }
        double n = TRAINING_WINDOW;
        double denominator = n * sxx - sx * sx;
        double slope = denominator == 0 ? 0 : (n * sxy - sx * sy) / denominator;
        double intercept = (sy - slope * sx) / n;
        return new double[] {intercept, slope};
    }

    private static double predicted(List<Rate> rates, int end, LocalDate day) {
        double[] coefficients = fit(rates, end);
        LocalDate origin = LocalDate.parse(rates.get(end - TRAINING_WINDOW).date());
        double x = ChronoUnit.DAYS.between(origin, day);
        return Math.max(0.00000001, coefficients[0] + coefficients[1] * x);
    }

    @GetMapping("/api/forecast/{base}/{quote}")
    public ForecastResult forecast(@PathVariable String base, @PathVariable String quote,
                                   @RequestParam(defaultValue = "5") int days) {
        if (days != 3 && days != 5 && days != 10) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Forecast must be 3, 5, or 10 days.");
        }
        RateHistory history = rates(base, quote);
        List<Rate> rates = history.rates();
        LocalDate last = LocalDate.parse(rates.get(rates.size() - 1).date());
        List<Forecast> predictions = new ArrayList<>();
        for (int day = 1; day <= days; day++) {
            LocalDate date = last.plusDays(day);
            predictions.add(new Forecast(date.toString(), predicted(rates, rates.size(), date)));
        }
        double modelTotal = 0, baselineTotal = 0;
        int observations = 0, windows = 0, wins = 0;
        int first = Math.max(TRAINING_WINDOW, rates.size() - 140);
        for (int end = first; end < rates.size() - 1; end++) {
            LocalDate cutoff = LocalDate.parse(rates.get(end - 1).date());
            LocalDate horizon = cutoff.plusDays(days);
            double modelError = 0, baselineError = 0;
            int windowCount = 0;
            for (int j = end; j < rates.size(); j++) {
                LocalDate testDay = LocalDate.parse(rates.get(j).date());
                if (testDay.isAfter(horizon)) break;
                modelError += Math.abs(predicted(rates, end, testDay) - rates.get(j).rate());
                baselineError += Math.abs(rates.get(end - 1).rate() - rates.get(j).rate());
                windowCount++;
            }
            if (windowCount > 0) {
                windows++;
                observations += windowCount;
                modelTotal += modelError;
                baselineTotal += baselineError;
                if (modelError < baselineError) wins++;
            }
        }
        Backtest backtest = new Backtest(windows, observations,
                observations == 0 ? 0 : modelTotal / observations,
                observations == 0 ? 0 : baselineTotal / observations, wins);
        return new ForecastResult(predictions, backtest);
    }
}

@RestControllerAdvice
class CurrencyErrorHandler {
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<Map<String, String>> handle(ResponseStatusException exception) {
        return ResponseEntity.status(exception.getStatusCode()).body(
                Map.of("message", exception.getReason() == null ? "Request failed." : exception.getReason()));
    }
}
