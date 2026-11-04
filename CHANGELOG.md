# 3.0.1

- [#143] rotate logs of every cluster instance
- [#210] fix `compress` and `rotateModule` ignored when set
- [#169] fix concurrent rotations of the same file filling the disk
- fix retention deleting archives of apps sharing a name suffix (`api` vs `my-api`)
- [#160] keep original file extension on rotation (`app.err` -> `app__<date>.err`)


# 3.0.0

- Update deps
- Windows behavior fix

# 2.7.0

- [#129] fix overwrite logs in cluster mode (@EllieSummer)
- [#90] Fixed typo by changing GMT-1 to GMT+1 to match the tz (@nitrocode)
