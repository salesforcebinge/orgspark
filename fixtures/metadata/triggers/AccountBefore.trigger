trigger AccountBefore on Account (before insert, before update) {
    for (Account a : Trigger.new) {
        if (a.Industry == null) { a.Industry = 'Unknown'; }
    }
}
