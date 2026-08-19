public with sharing class BadClass {
    void run() {
        List<Phantom__c> ghosts = [SELECT Id FROM Phantom__c];
        List<FSL__Asset__c> assets = [SELECT Id FROM FSL__Asset__c];
    }
}
