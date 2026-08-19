/** Order totals service — handler-pattern, bulkified. */
public with sharing class GoodOrderService {
    public static Decimal total(List<Order> orders) {
        Decimal t = 0;
        for (Order o : orders) { t += o.TotalAmount; }
        return t;
    }
}
