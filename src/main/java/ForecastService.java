package com.example.stockmarket;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class ForecastService {
    private ForecastService() {}
    public record Observation(String date, double close) {}
    public record Prediction(String date, double predictedClose) {}
    public static Map<String, Object> forecast(List<Observation> observations, int horizon) {
        if (horizon < 1 || horizon > 10) throw new IllegalArgumentException("Horizon must be 1-10 sessions");
        if (observations.size() < 30) throw new IllegalArgumentException("At least 30 observations are required");
        for (Observation o : observations)
            if (!Double.isFinite(o.close()) || o.close() <= 0)
                throw new IllegalArgumentException("Invalid close");
        int n = Math.min(30, observations.size());
        List<Observation> recent = observations.subList(observations.size() - n, observations.size());
        // Fit the validation model on the earliest 80% of the window.
        int split = (int) Math.floor(n * 0.8);
        double[] train = recent.subList(0, split).stream().mapToDouble(Observation::close).toArray();
        double[] validation = recent.subList(split, n).stream().mapToDouble(Observation::close).toArray();
        double[] initialFit = fit(train);
        double mae = 0, naiveMae = 0;
        for (int i = 0; i < validation.length; i++) {
            mae += Math.abs(validation[i] - predict(initialFit, split + i));
            naiveMae += Math.abs(validation[i] - recent.get(split + i - 1).close());
        }
        mae /= validation.length;
        naiveMae /= validation.length;
        double[] all = recent.stream().mapToDouble(Observation::close).toArray();
        double[] model = fit(all);
        LocalDate date = LocalDate.parse(recent.get(n - 1).date());
        List<Prediction> future = new ArrayList<>();
        for (int i = 1; i <= horizon; i++) {
            do {
                date = date.plusDays(1);
            } while (date.getDayOfWeek() == DayOfWeek.SATURDAY || date.getDayOfWeek() == DayOfWeek.SUNDAY);
            future.add(new Prediction(date.toString(), Math.max(0, predict(model, n - 1 + i))));
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("model", "Ordinary least squares linear trend (latest 30 sessions)");
        out.put("asOf", recent.get(n - 1).date());
        out.put("lastClose", recent.get(n - 1).close());
        out.put("horizon", horizon);
        out.put("predictions", future);
        out.put("validationMAE", mae);
        out.put("naiveValidationMAE", naiveMae);
        out.put("validationSessions", validation.length);
        out.put("method", "80% chronological training, 20% holdout; final model refitted on latest 30 sessions");
        out.put("warning", "Experimental educational extrapolation, not a reliable trading signal. " +
                "Dates skip weekends but not exchange holidays. No confidence intervals. Compare validation error against naive baseline.");
        return out;
    }
    private static double[] fit(double[] prices) {
        double meanIndex = (prices.length - 1) / 2.0;
        double meanPrice = Arrays.stream(prices).average().orElseThrow();
        double covariance = 0;
        double variance = 0;
        for (int i = 0; i < prices.length; i++) {
            double offset = i - meanIndex;
            covariance += offset * (prices[i] - meanPrice);
            variance += offset * offset;
        }
        double slope = covariance / variance;
        return new double[]{meanPrice - slope * meanIndex, slope};
    }

    private static double predict(double[] fit, int index) {
        return fit[0] + fit[1] * index;
    }
}
