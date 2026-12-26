// Command read-this-go serves Piper voices over HTTP.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

const (
	address    = ":5002"
	voicesDir  = "/voices"
	espeakData = "/usr/share/espeak-ng-data"
	onnxLib    = "/usr/lib/libonnxruntime.so"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "check a running server and exit")
	flag.Parse()

	run := serve
	if *healthcheck {
		run = checkHealth
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func serve() error {
	threads := 4
	if value := os.Getenv("TTS_THREADS"); value != "" {
		var err error
		if threads, err = strconv.Atoi(value); err != nil {
			return errors.New("TTS_THREADS must be a number")
		}
	}

	start := time.Now()
	if err := initEspeak(espeakData); err != nil {
		return err
	}
	if err := initONNX(onnxLib); err != nil {
		return err
	}
	voices, err := loadVoices(voicesDir, threads)
	if err != nil {
		return err
	}
	// The first run of a model is slow, so do it before accepting requests.
	for _, voice := range voices {
		if _, err := voice.synthesize(context.Background(), "a", 1); err != nil {
			return err
		}
		log.Printf("loaded %s", voice.ID)
	}

	server := &http.Server{
		Addr:              address,
		Handler:           newHandler(voices),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		server.Shutdown(timeout)
	}()

	log.Printf("listening on %s after %s", address, time.Since(start).Round(time.Millisecond))
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// checkHealth backs the container's health check: the image has no shell or curl.
func checkHealth() error {
	client := http.Client{Timeout: 3 * time.Second}
	response, err := client.Get("http://127.0.0.1" + address + "/health")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errors.New(response.Status)
	}
	return nil
}
