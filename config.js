/* Your YouTube Data API key. Paste it between the quotes.

   Leave it empty and everything still works except Search - the playlists,
   likes, history and queue need no key at all.

   This file is served to the browser, so the key is readable by anyone who
   opens the site. That is normal for a browser key and the reason you restrict
   it to this one site in the Google Cloud console (see SETUP.md). The worst a
   copied key can do is spend your free daily search quota.                   */
window.FS_CONFIG = {
  apiKey: 'AIzaSyBh_QM59jgAKr9sGL1ULaGUt_WPnCY9cxU',

  /* Results per search. Each search costs 101 units of the 10,000 free units a
     day whatever this is, so there is no reason to go low. */
  results: 20,

  /* How long a cached search stays fresh, in days. */
  cacheDays: 30
};
