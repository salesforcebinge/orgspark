@isTest
private class GoodOrderServiceTest {
    @isTest static void totals() {
        System.assertEquals(0, GoodOrderService.total(new List<Order>()));
    }
}
