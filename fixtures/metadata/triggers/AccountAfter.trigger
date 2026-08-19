trigger AccountAfter on Account (after update) {
    List<Case> cases = [SELECT Id FROM Case WHERE AccountId IN :Trigger.newMap.keySet()];
}
