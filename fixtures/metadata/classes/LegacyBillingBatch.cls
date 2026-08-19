public class LegacyBillingBatch implements Database.Batchable<SObject> {
    public Database.QueryLocator start(Database.BatchableContext bc) {
        return Database.getQueryLocator('SELECT Id FROM Invoice__c');
    }
    public void execute(Database.BatchableContext bc, List<SObject> scope) {
        for (SObject s : scope) {
            List<Contact> cs = [SELECT Id FROM Contact WHERE AccountId = :s.Id];
            update cs;
        }
        Id hardcoded = '0013000000AbCdEFGH';
    }
    public void finish(Database.BatchableContext bc) {}
}
