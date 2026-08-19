trigger CaseTrigger on Case (before insert, after insert) {
    CaseTriggerHandler.run(Trigger.new, Trigger.operationType);
}
